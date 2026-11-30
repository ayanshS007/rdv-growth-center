/**
 * Seeds the simulated dataset rdv_2026_plan (Rendezvous 2026) from
 * config/rdv_2026_plan.ts. Every planning number comes from that file.
 *
 * - Reads the enum values of campusfest_2025 (read only) and uses only those.
 * - Idempotent: deletes and rewrites rdv_2026_plan, and its original_snapshot,
 *   in one transaction (private.apply_simulated_seed), tagged as an import so
 *   the edit-log trigger skips it. campusfest_2025 is never written.
 * - At most 1,000 rows per INSERT. Prints rows and timing per table.
 * - Then VACUUM (FULL, ANALYZE) each rewritten table, so a re-seed gives back
 *   the space of the rows it replaced, and reports the database size.
 * - Then verifies: database outcomes = generated outcomes, the per-campaign
 *   table, each demo story, the content hash, and that campusfest_2025 and
 *   the edit log did not change, and that the database is within its size budget.
 *
 * Usage:
 *   npm run db:seed-rdv                      # seed and verify
 *   npm run db:seed-rdv -- --dry-run         # generate and report only, write nothing
 *   npm run db:seed-rdv -- --markdown        # also print the per-campaign table as Markdown
 *   npm run db:seed-rdv -- --sizes           # only report the database and table sizes
 *   npm run db:seed-rdv -- --via=postgres    # over DATABASE_URL (laptop or CI)
 *
 * In a Claude Code cloud session, prefix with NODE_USE_ENV_PROXY=1.
 */
import { randomUUID } from "node:crypto";

import type { SqlRunner } from "@/lib/db/sql-runner";
import { type CampaignOutcomeSqlRow, campaignOutcomesSql, outcomesFromSqlRows } from "@/lib/metrics/campaign-outcomes";
import { type DatabaseHash, databaseHashSql, parseDatabaseHash } from "@/lib/seed/rdv-2026/hash";
import {
  VOCABULARY_DATASET_ID,
  generateFromDatabase,
  generatedOutcomes,
  readDatabaseSizes,
  seedRdv2026,
  spendNotModelled,
} from "@/lib/seed/rdv-2026/pipeline";
import { buildPlanReport, checkDemoStories, formatCount, formatReportTable } from "@/lib/seed/rdv-2026/report";
import { RDV_2026_PLAN } from "@config/rdv_2026_plan";

import { createRunnerFromEnv, exitWithError, parseViaFlag } from "./lib/runner";

const EDITED_BY = "scripts/seed_rdv_2026.ts";
const APPLY_TIMEOUT_MS = 15 * 60_000;
/** Size budget for the whole database (the Supabase project limit is higher; this leaves headroom for a re-seed). */
const DATABASE_SIZE_BUDGET_MB = 250;
const MB = 1024 * 1024;

async function databaseHash(runner: SqlRunner, datasetId: string): Promise<DatabaseHash> {
  const [row] = await runner.query<{ content_hash: string; tables: unknown }>(databaseHashSql(datasetId));
  return parseDatabaseHash(row);
}

async function editLogCount(runner: SqlRunner): Promise<number> {
  const [row] = await runner.query<{ n: number }>("select count(*)::int as n from public.edit_log");
  return Number(row.n);
}

/** Prints the database size and every table's size; returns the total in MB. */
async function printSizes(runner: SqlRunner): Promise<number> {
  const { databaseBytes, tables } = await readDatabaseSizes(runner);
  const mb = (bytes: number) => (bytes / MB).toFixed(1);
  console.log(`\nDatabase size: ${mb(databaseBytes)} MB (budget ${DATABASE_SIZE_BUDGET_MB} MB)`);
  console.log(`  ${"table".padEnd(36)} ${"total MB".padStart(9)} ${"table MB".padStart(9)} ${"index MB".padStart(9)}`);
  for (const t of tables) {
    console.log(
      `  ${`${t.schema}.${t.table}`.padEnd(36)} ${mb(t.totalBytes).padStart(9)} ${mb(t.tableBytes).padStart(9)} ${mb(t.indexBytes).padStart(9)}`,
    );
  }
  const listed = tables.reduce((n, t) => n + t.totalBytes, 0);
  console.log(`  ${"(all tables above)".padEnd(36)} ${mb(listed).padStart(9)}`);
  console.log(`  ${"(system catalogs, other schemas)".padEnd(36)} ${mb(databaseBytes - listed).padStart(9)}`);
  return databaseBytes / MB;
}

function printReport(outcomes: ReturnType<typeof generatedOutcomes>, markdown: boolean): boolean {
  const report = buildPlanReport(RDV_2026_PLAN, outcomes);
  console.log(`\nPlanned vs simulated, per campaign (${RDV_2026_PLAN.datasetId}, simulated)\n`);
  console.log(formatReportTable(report, "console"));
  if (markdown) console.log(`\n${formatReportTable(report, "markdown")}`);

  console.log("\nDemo stories");
  const stories = checkDemoStories(RDV_2026_PLAN, outcomes);
  for (const s of stories) console.log(`  ${s.pass ? "PASS" : "FAIL"}  ${s.title}\n        ${s.detail}`);
  return stories.every((s) => s.pass);
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const sizesOnly = argv.includes("--sizes");
  const markdown = argv.includes("--markdown");
  const via = parseViaFlag(argv);
  const runner = await createRunnerFromEnv(via);
  const applyRunner = await createRunnerFromEnv(via, { timeoutMs: APPLY_TIMEOUT_MS, retries: 0 });
  const ds = RDV_2026_PLAN.datasetId;
  console.log(`Seeding ${ds} via ${runner.via} (${runner.target})`);
  console.log(`Enum values and name pools come from ${VOCABULARY_DATASET_ID} (read only).\n`);

  try {
    if (sizesOnly) {
      const total = await printSizes(runner);
      process.exit(total <= DATABASE_SIZE_BUDGET_MB ? 0 : 1);
    }
    if (dryRun) {
      const { dataset, contentHash } = await generateFromDatabase(runner, RDV_2026_PLAN);
      for (const { table, rows } of dataset.tables) console.log(`  ${table.padEnd(22)} ${String(rows.length).padStart(7)} rows`);
      console.log(`  ${"thresholds".padEnd(22)} ${String(dataset.thresholds.length).padStart(7)} rows`);
      console.log(`\nContent hash ${contentHash}\nDry run: nothing written.`);
      const ok = printReport(generatedOutcomes(dataset, RDV_2026_PLAN), markdown);
      process.exit(ok ? 0 : 1);
    }

    const campusfestBefore = await databaseHash(runner, VOCABULARY_DATASET_ID);
    const editLogBefore = await editLogCount(runner);

    const result = await seedRdv2026(runner, {
      plan: RDV_2026_PLAN,
      editedBy: EDITED_BY,
      runId: `${ds}-${new Date().toISOString()}-${randomUUID().slice(0, 8)}`,
      applyRunner,
      log: (line) => console.log(line),
    });

    console.log(`\nStaged in private.seed_staging: ${result.stage.requests} requests, ${result.stage.ms} ms`);
    console.log(`  ${"table".padEnd(22)} ${"rows".padStart(7)} ${"chunks".padStart(7)} ${"ms".padStart(7)}`);
    for (const t of result.stage.tables) {
      console.log(`  ${t.table.padEnd(22)} ${String(t.rows).padStart(7)} ${String(t.chunks).padStart(7)} ${String(t.ms).padStart(7)}`);
    }

    console.log(`\nLoaded in one transaction (delete + rewrite + snapshot): ${result.apply.ms} ms`);
    const problems: string[] = [];
    const expected: Record<string, number> = Object.fromEntries(result.dataset.tables.map((t) => [t.table, t.rows.length]));
    expected.thresholds = result.dataset.thresholds.length;
    expected.original_snapshot = result.dataset.tables.reduce((n, t) => n + t.rows.length, 0);
    for (const [table, want] of Object.entries(expected)) {
      const got = result.apply.counts[table];
      console.log(`  ${table.padEnd(22)} ${String(got).padStart(7)} rows${got === want ? "" : `  (expected ${want})`}`);
      if (got !== want) problems.push(`${table}: loaded ${got} rows, generated ${want}`);
    }

    console.log(`\nVacuumed (full, analyze): ${result.vacuum.ms} ms`);
    for (const v of result.vacuum.tables) console.log(`  ${v.table.padEnd(30)} ${String(v.ms).padStart(7)} ms`);

    // Verify -------------------------------------------------------------------------------
    console.log("\nVerifying");
    const sqlRows = await runner.query<CampaignOutcomeSqlRow>(campaignOutcomesSql(ds));
    const dbOutcomes = outcomesFromSqlRows(sqlRows, { spendNotModelled: spendNotModelled(RDV_2026_PLAN) });
    const memOutcomes = generatedOutcomes(result.dataset, RDV_2026_PLAN);
    const outcomesMatch = JSON.stringify(dbOutcomes) === JSON.stringify(memOutcomes);
    console.log(`  ${outcomesMatch ? "ok " : "NO "} outcomes computed in SQL match the generated rows`);
    if (!outcomesMatch) problems.push("database outcomes differ from the generated rows");

    const rdvHash = await databaseHash(runner, ds);
    const countsOk = Object.entries(expected).every(([t, n]) => rdvHash.tables[t]?.rows === n);
    console.log(`  ${countsOk ? "ok " : "NO "} row counts in the database match the generated rows`);
    if (!countsOk) problems.push("row counts in the database differ from the generated rows");

    const campusfestAfter = await databaseHash(runner, VOCABULARY_DATASET_ID);
    const campusfestSame = campusfestAfter.contentHash === campusfestBefore.contentHash;
    console.log(
      `  ${campusfestSame ? "ok " : "NO "} ${VOCABULARY_DATASET_ID} unchanged (hash ${campusfestAfter.contentHash}, ` +
        `${formatCount(Object.values(campusfestAfter.tables).reduce((n, t) => n + t.rows, 0))} rows incl. snapshot)`,
    );
    if (!campusfestSame) problems.push(`${VOCABULARY_DATASET_ID} changed`);

    const editLogAfter = await editLogCount(runner);
    console.log(`  ${editLogAfter === editLogBefore ? "ok " : "NO "} edit_log unchanged (${editLogAfter} rows): the seed is not logged as edits`);
    if (editLogAfter !== editLogBefore) problems.push(`edit_log grew from ${editLogBefore} to ${editLogAfter}`);

    console.log(`\nGenerated content hash  ${result.contentHash}`);
    console.log(`Database content hash   ${rdvHash.contentHash}  (equal on every run of the same config)`);

    if (!printReport(dbOutcomes, markdown)) problems.push("a demo story did not show up");

    const totalMb = await printSizes(runner);
    if (totalMb > DATABASE_SIZE_BUDGET_MB) {
      problems.push(`the database is ${totalMb.toFixed(1)} MB, over the ${DATABASE_SIZE_BUDGET_MB} MB budget: trim interactions first`);
    }

    if (problems.length) {
      console.error(`\n${problems.length} problem(s):\n  ${problems.join("\n  ")}`);
      process.exit(1);
    }
    console.log(`\nSeed complete. reset_dataset('${ds}') restores these values.`);
  } finally {
    await runner.close();
    await applyRunner.close();
  }
}

main().catch(exitWithError);
