/**
 * Seeds the simulated dataset rdv_2026_plan through a SqlRunner, so the only
 * database access is SQL over POST /v1/projects/{ref}/database/query (or
 * DATABASE_URL from a laptop or CI).
 *
 * 1. Read the enum values and name pools from campusfest_2025 (read only).
 * 2. Generate every row from the plan (pure, fixed seed) and validate it.
 * 3. Stage the rows in private.seed_staging, at most 1,000 rows per INSERT.
 * 4. private.apply_simulated_seed() deletes and rewrites the dataset, and its
 *    original_snapshot, in one transaction, tagged as an import so the
 *    edit-log trigger skips it.
 * 5. VACUUM (FULL, ANALYZE) each rewritten table: the rewrite leaves the old
 *    rows as dead space (a full copy of the dataset), and queries right after
 *    the load need fresh statistics.
 *
 * No `server-only` import: scripts and tests use this.
 */
import { type SqlRunner, sqlLiteral } from "@/lib/db/sql-runner";
import { SOURCE_TABLES } from "@/lib/import/attendee-workbook";
import { type DatasetOutcomes, computeCampaignOutcomes } from "@/lib/metrics/campaign-outcomes";
import { type Vocabulary, parseVocabulary, vocabularySql } from "@/lib/seed/vocabulary";
import type { RdvPlan } from "@config/rdv_2026_plan";

import { type GeneratedDataset, generateRdvPlan } from "./generate";
import { contentHash } from "./hash";
import { validateDataset } from "./validate";

/** The user-set cap: no INSERT carries more than this many rows. */
export const MAX_ROWS_PER_STATEMENT = 1_000;
/** The Management API refuses bodies of about 3 MB; stay well below. */
export const MAX_REQUEST_BYTES = 1_800_000;
export const VOCABULARY_DATASET_ID = "campusfest_2025";

export interface StageChunk {
  table: string;
  chunkNo: number;
  rowCount: number;
  sql: string;
}

/** One INSERT per chunk of at most MAX_ROWS_PER_STATEMENT rows. Idempotent per (run, table, chunk). */
export function buildStageChunks(dataset: GeneratedDataset, runId: string): StageChunk[] {
  const all = [...dataset.tables, { table: "thresholds", rows: dataset.thresholds }];
  const chunks: StageChunk[] = [];
  for (const { table, rows } of all) {
    for (let i = 0, chunkNo = 0; i < rows.length; i += MAX_ROWS_PER_STATEMENT, chunkNo++) {
      const slice = rows.slice(i, i + MAX_ROWS_PER_STATEMENT);
      chunks.push({
        table,
        chunkNo,
        rowCount: slice.length,
        sql:
          "insert into private.seed_staging (run_id, dataset_id, table_name, chunk_no, rows) values (" +
          [sqlLiteral(runId), sqlLiteral(dataset.datasetId), sqlLiteral(table), String(chunkNo)].join(", ") +
          `, ${sqlLiteral(JSON.stringify(slice))}::jsonb) ` +
          "on conflict (run_id, table_name, chunk_no) do update set rows = excluded.rows, staged_at = now();",
      });
    }
  }
  return chunks;
}

/** Packs chunk statements into request bodies below maxBytes (one chunk always fits alone). */
export function packRequests(chunks: readonly StageChunk[], maxBytes = MAX_REQUEST_BYTES): StageChunk[][] {
  const requests: StageChunk[][] = [];
  let current: StageChunk[] = [];
  let size = 0;
  for (const chunk of chunks) {
    const bytes = Buffer.byteLength(chunk.sql) + 1;
    if (bytes > maxBytes) throw new Error(`${chunk.table} chunk ${chunk.chunkNo} is ${bytes} bytes, over the ${maxBytes}-byte request limit`);
    if (current.length && size + bytes > maxBytes) {
      requests.push(current);
      current = [];
      size = 0;
    }
    current.push(chunk);
    size += bytes;
  }
  if (current.length) requests.push(current);
  return requests;
}

export const stageRequestSql = (chunks: readonly StageChunk[]) => `-- seed:stage\n${chunks.map((c) => c.sql).join("\n")}`;

export function applySql(datasetId: string, runId: string, editedBy: string): string {
  return `-- seed:apply
set local statement_timeout = '15min';
select private.apply_simulated_seed(${sqlLiteral(datasetId)}, ${sqlLiteral(runId)}, ${sqlLiteral(editedBy)}) as counts`;
}

/** The tables a seed rewrites (plus the staging table it empties). */
export const SEEDED_TABLES = [
  ...SOURCE_TABLES.map((s) => `public.${s.table}`),
  "public.thresholds",
  "public.original_snapshot",
  "private.seed_staging",
];

/**
 * Gives back the space of the rows the rewrite replaced, and refreshes planner
 * statistics (without them the first queries after a load can pick
 * nested-loop plans and run for minutes). One statement per table, because
 * VACUUM cannot run inside a transaction. It locks the table for a few seconds.
 */
export function vacuumSql(table: string): string {
  return `-- seed:vacuum\nvacuum (full, analyze) ${table}`;
}

/** Database size and the size of every table in public and private (bytes, with indexes and TOAST). */
export function databaseSizeSql(): string {
  return `-- seed:sizes
select n.nspname as schema, c.relname as table_name,
       pg_total_relation_size(c.oid)::bigint as total_bytes,
       pg_relation_size(c.oid)::bigint as table_bytes,
       pg_indexes_size(c.oid)::bigint as index_bytes,
       pg_database_size(current_database())::bigint as database_bytes
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where c.relkind = 'r' and n.nspname in ('public', 'private')
 order by pg_total_relation_size(c.oid) desc, c.relname`;
}

export interface TableSize {
  schema: string;
  table: string;
  totalBytes: number;
  tableBytes: number;
  indexBytes: number;
}

export async function readDatabaseSizes(runner: SqlRunner): Promise<{ databaseBytes: number; tables: TableSize[] }> {
  const rows = await runner.query<Record<string, string | number>>(databaseSizeSql());
  return {
    databaseBytes: Number(rows[0]?.database_bytes ?? 0),
    tables: rows.map((r) => ({
      schema: String(r.schema),
      table: String(r.table_name),
      totalBytes: Number(r.total_bytes),
      tableBytes: Number(r.table_bytes),
      indexBytes: Number(r.index_bytes),
    })),
  };
}

export function campusfestTargetsSql(): string {
  return `-- seed:campusfest-targets
select identified_external_people_goal, registration_goal
  from public.targets where dataset_id = ${sqlLiteral(VOCABULARY_DATASET_ID)}
 order by effective_at desc limit 1`;
}

export async function loadVocabulary(runner: SqlRunner, datasetId = VOCABULARY_DATASET_ID): Promise<Vocabulary> {
  const [row] = await runner.query<{ vocabulary: unknown }>(vocabularySql(datasetId));
  const vocabulary = parseVocabulary(row?.vocabulary);
  if (vocabulary.enums.person_type.length === 0) {
    throw new Error(`${datasetId} has no people: import it first (npm run db:import)`);
  }
  return vocabulary;
}

/** The plan's identified-people ratio is the campusfest_2025 revised plan's; check it still is. */
export async function checkCampusfestRatio(runner: SqlRunner, plan: RdvPlan): Promise<void> {
  const [row] = await runner.query<{ identified_external_people_goal: number; registration_goal: number }>(
    campusfestTargetsSql(),
  );
  const want = plan.targets.campusfestRevisedPlan;
  if (
    !row ||
    Number(row.identified_external_people_goal) !== want.identifiedExternalPeopleGoal ||
    Number(row.registration_goal) !== want.registrationGoal
  ) {
    throw new Error(
      `config says the campusfest_2025 revised plan is ${want.identifiedExternalPeopleGoal}/${want.registrationGoal} ` +
        `identified people per registration, but the database has ${row?.identified_external_people_goal}/${row?.registration_goal}`,
    );
  }
}

export interface TableTiming {
  table: string;
  rows: number;
  chunks: number;
  ms: number;
}

export interface SeedResult {
  dataset: GeneratedDataset;
  contentHash: string;
  runId: string;
  stage: { requests: number; ms: number; tables: TableTiming[] };
  apply: { ms: number; counts: Record<string, number> };
  vacuum: { ms: number; tables: { table: string; ms: number }[] };
}

export interface SeedOptions {
  plan: RdvPlan;
  editedBy: string;
  runId: string;
  /** Parallel staging requests. */
  concurrency?: number;
  /** Runner for the one-transaction load: give it a long timeout and no retries. Defaults to `runner`. */
  applyRunner?: SqlRunner;
  log?: (line: string) => void;
}

/** Generates, validates and hashes without touching the database (beyond the vocabulary read). */
export async function generateFromDatabase(runner: SqlRunner, plan: RdvPlan) {
  const vocabulary = await loadVocabulary(runner);
  await checkCampusfestRatio(runner, plan);
  const dataset = generateRdvPlan(plan, vocabulary);
  const problems = validateDataset(dataset, plan, vocabulary);
  if (problems.length) throw new Error(`The generated dataset is invalid:\n  ${problems.join("\n  ")}`);
  return { vocabulary, dataset, contentHash: contentHash(dataset) };
}

export async function seedRdv2026(runner: SqlRunner, options: SeedOptions): Promise<SeedResult> {
  const log = options.log ?? (() => {});
  const { plan, runId } = options;

  const started = performance.now();
  const { dataset, contentHash: hash } = await generateFromDatabase(runner, plan);
  log(`Generated ${dataset.tables.reduce((n, t) => n + t.rows.length, 0)} rows in ${Math.round(performance.now() - started)} ms (content hash ${hash.slice(0, 16)}…)`);

  // Stage: requests run in parallel; each table's time is from its first request start to its last request end.
  const chunks = buildStageChunks(dataset, runId);
  const requests = packRequests(chunks);
  const spans = new Map<string, { start: number; end: number; rows: number; chunks: number }>();
  for (const c of chunks) {
    const s = spans.get(c.table) ?? { start: Number.POSITIVE_INFINITY, end: 0, rows: 0, chunks: 0 };
    s.rows += c.rowCount;
    s.chunks++;
    spans.set(c.table, s);
  }
  const stageStarted = performance.now();
  let next = 0;
  const worker = async () => {
    while (next < requests.length) {
      const request = requests[next++];
      const t0 = performance.now();
      await runner.query(stageRequestSql(request));
      const t1 = performance.now();
      for (const c of request) {
        const s = spans.get(c.table)!;
        s.start = Math.min(s.start, t0);
        s.end = Math.max(s.end, t1);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.concurrency ?? 4, requests.length) }, worker));
  const stageMs = performance.now() - stageStarted;
  const tables = [...spans].map(([table, s]) => ({ table, rows: s.rows, chunks: s.chunks, ms: Math.round(s.end - s.start) }));

  const applyStarted = performance.now();
  const [applied] = await (options.applyRunner ?? runner).query<{ counts: unknown }>(
    applySql(dataset.datasetId, runId, options.editedBy),
  );
  const counts = (typeof applied?.counts === "string" ? JSON.parse(applied.counts) : applied?.counts) as Record<string, number>;
  const applyMs = performance.now() - applyStarted;

  const vacuumStarted = performance.now();
  const vacuumed: { table: string; ms: number }[] = [];
  for (const table of SEEDED_TABLES) {
    const t0 = performance.now();
    await (options.applyRunner ?? runner).query(vacuumSql(table));
    vacuumed.push({ table, ms: Math.round(performance.now() - t0) });
  }
  const vacuumMs = performance.now() - vacuumStarted;

  return {
    dataset,
    contentHash: hash,
    runId,
    stage: { requests: requests.length, ms: Math.round(stageMs), tables },
    apply: { ms: Math.round(applyMs), counts },
    vacuum: { ms: Math.round(vacuumMs), tables: vacuumed },
  };
}

/** Campaigns whose spend is not modelled: their cost per attendee is "not modelled". */
export const spendNotModelled = (plan: RdvPlan) => plan.campaigns.filter((c) => !c.spendModelled).map((c) => c.id);

/** Outcomes computed from the generated rows (to compare with the database's). */
export function generatedOutcomes(dataset: GeneratedDataset, plan: RdvPlan): DatasetOutcomes {
  const rows = (table: string) => dataset.tables.find((t) => t.table === table)?.rows ?? [];
  return computeCampaignOutcomes(
    {
      campaigns: rows("campaigns"),
      people: rows("people"),
      registrations: rows("registrations"),
      checkins: rows("checkins"),
      dailyMarketing: rows("daily_marketing"),
    },
    { spendNotModelled: spendNotModelled(plan) },
  );
}
