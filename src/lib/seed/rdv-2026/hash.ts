import { createHash } from "node:crypto";

import { sqlLiteral } from "@/lib/db/sql-runner";

import type { GeneratedDataset } from "./generate";

/**
 * SHA-256 of a generated dataset: every table's rows, in order, as JSON.
 * Two runs with the same plan and vocabulary must give the same hash.
 */
export function contentHash(dataset: GeneratedDataset): string {
  const hash = createHash("sha256");
  for (const { table, rows } of dataset.tables) {
    for (const row of rows) hash.update(`${table}\t${JSON.stringify(row)}\n`);
  }
  for (const row of dataset.thresholds) hash.update(`thresholds\t${JSON.stringify(row)}\n`);
  for (const row of dataset.campaignPlans) hash.update(`campaign_plans\t${JSON.stringify(row)}\n`);
  return hash.digest("hex");
}

/**
 * The same idea in the database: an md5 per table over the dataset's rows in
 * key order (thresholds and campaign plans without their generated id and
 * timestamps, the snapshot without captured_at), and an md5 over those. Equal across two
 * seeds means the stored content is identical.
 */
export function databaseHashSql(datasetId: string): string {
  const ds = sqlLiteral(datasetId);
  const parts: [string, string, string][] = [
    ["event", "t::text", "dataset_id"],
    ["targets", "t::text", "effective_at"],
    ["owners", "t::text", "owner_id"],
    ["campaigns", "t::text", "campaign_id"],
    ["people", "t::text", "person_id"],
    ["daily_marketing", "t::text", "activity_id"],
    ["interactions", "t::text", "interaction_id"],
    ["registrations", "t::text", "registration_id"],
    ["registration_history", "t::text", "history_id"],
    ["checkins", "t::text", "event_id"],
    [
      "thresholds",
      "(t.dataset_id, t.is_simulated, t.campaign_id, t.metric, t.direction, t.scale_at, t.change_at, t.stop_at, t.check_date, t.rationale)::text",
      "campaign_id, metric",
    ],
    [
      "campaign_plans",
      "(t.dataset_id, t.is_simulated, t.campaign_id, t.kind, t.planned_attendees, t.planned_sign_ups, t.planned_impressions, t.planned_spend_inr, t.spend_modelled, t.basis)::text",
      "campaign_id",
    ],
    ["original_snapshot", "(t.table_name, t.row_key, t.row_data)::text", "table_name, row_key"],
  ];
  const selects = parts.map(
    ([table, expr, order]) =>
      `select ${sqlLiteral(table)} as table_name, count(*)::int as row_count, ` +
      `md5(coalesce(string_agg(${expr}, E'\\n' order by ${order}), '')) as md5 ` +
      `from public.${table} t where t.dataset_id = ${ds}`,
  );
  return `-- seed:database-hash
with per_table as (
  ${selects.join("\n  union all ")}
)
select md5(string_agg(table_name || ':' || md5, ',' order by table_name collate "C")) as content_hash,
       jsonb_object_agg(table_name, jsonb_build_object('rows', row_count, 'md5', md5)) as tables
  from per_table`;
}

export interface DatabaseHash {
  contentHash: string;
  tables: Record<string, { rows: number; md5: string }>;
}

export function parseDatabaseHash(row: { content_hash: string; tables: unknown }): DatabaseHash {
  const tables = (typeof row.tables === "string" ? JSON.parse(row.tables) : row.tables) as DatabaseHash["tables"];
  return { contentHash: row.content_hash, tables };
}
