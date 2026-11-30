import { SOURCE_TABLES, type DbRow, type SourceTable } from "@/lib/import/attendee-workbook";
import { ENUM_COLUMNS, type Vocabulary } from "@/lib/seed/vocabulary";
import type { RdvPlan } from "@config/rdv_2026_plan";

import type { GeneratedDataset } from "./generate";

/**
 * Checks a generated dataset before it is written: unique keys, references
 * that resolve (the database checks foreign keys too, but only at commit),
 * enum values from the campusfest_2025 vocabulary, the simulated flag, and
 * timestamps inside the history window. Returns the problems found.
 */
export function validateDataset(dataset: GeneratedDataset, plan: RdvPlan, vocabulary: Vocabulary): string[] {
  const problems: string[] = [];
  const rowsOf = (table: SourceTable) => dataset.tables.find((t) => t.table === table)?.rows ?? [];
  const keySet = (table: SourceTable, column: string) => new Set(rowsOf(table).map((r) => r[column]));

  for (const spec of SOURCE_TABLES) {
    const rows = rowsOf(spec.table);
    const seen = new Set<string>();
    for (const row of rows) {
      if (row.dataset_id !== dataset.datasetId || row.is_simulated !== true) {
        problems.push(`${spec.table}: a row is not a simulated ${dataset.datasetId} row`);
        break;
      }
      const key = spec.key.map((k) => String(row[k])).join("|") || String(row.dataset_id);
      if (seen.has(key)) problems.push(`${spec.table}: duplicate key ${key}`);
      seen.add(key);
    }
  }

  for (const { key, table, column } of ENUM_COLUMNS) {
    const allowed = new Set(vocabulary.enums[key]);
    const bad = new Set(rowsOf(table).map((r) => r[column]).filter((x) => x !== null && !allowed.has(String(x))));
    if (bad.size) problems.push(`${table}.${column}: values not in campusfest_2025: ${[...bad].join(", ")}`);
  }

  const refs: [SourceTable, string, SourceTable, string][] = [
    ["campaigns", "owner_id", "owners", "owner_id"],
    ["daily_marketing", "campaign_id", "campaigns", "campaign_id"],
    ["daily_marketing", "owner_id", "owners", "owner_id"],
    ["people", "first_campaign_id", "campaigns", "campaign_id"],
    ["people", "owner_id", "owners", "owner_id"],
    ["interactions", "person_id", "people", "person_id"],
    ["interactions", "campaign_id", "campaigns", "campaign_id"],
    ["registrations", "person_id", "people", "person_id"],
    ["registrations", "campaign_id", "campaigns", "campaign_id"],
    ["registration_history", "registration_id", "registrations", "registration_id"],
    ["registration_history", "person_id", "people", "person_id"],
    ["checkins", "person_id", "people", "person_id"],
    ["checkins", "registration_id", "registrations", "registration_id"],
    ["checkins", "campaign_id", "campaigns", "campaign_id"],
  ];
  for (const [table, column, target, targetColumn] of refs) {
    const keys = keySet(target, targetColumn);
    const missing = rowsOf(table).filter((r) => r[column] !== null && !keys.has(r[column]));
    if (missing.length) problems.push(`${table}.${column}: ${missing.length} value(s) not found in ${target}`);
  }
  for (const t of dataset.thresholds) {
    if (!keySet("campaigns", "campaign_id").has(t.campaign_id)) problems.push(`thresholds: unknown campaign ${t.campaign_id}`);
  }
  const planned = new Set(dataset.campaignPlans.map((p) => p.campaign_id));
  for (const id of keySet("campaigns", "campaign_id")) {
    if (!planned.has(id)) problems.push(`campaign_plans: no plan for campaign ${id}`);
  }
  for (const p of dataset.campaignPlans) {
    if (!keySet("campaigns", "campaign_id").has(p.campaign_id)) problems.push(`campaign_plans: unknown campaign ${p.campaign_id}`);
    if (p.spend_modelled === false && p.planned_spend_inr !== null) {
      problems.push(`campaign_plans: ${p.campaign_id} has planned spend but spend is not modelled`);
    }
  }

  // Every timestamp and date inside the history window.
  const from = Date.parse(`${plan.event.historyStart}T00:00:00+05:30`);
  const to = Date.parse(`${plan.event.historyEnd}T23:59:59+05:30`);
  for (const spec of SOURCE_TABLES) {
    if (spec.table === "event") continue;
    for (const [column, type] of Object.entries(spec.columns)) {
      if (type !== "timestamptz" && type !== "date") continue;
      const outside = rowsOf(spec.table).filter((r: DbRow) => {
        const value = r[column];
        if (value === null) return false;
        const ms = Date.parse(type === "date" ? `${value}T12:00:00+05:30` : String(value));
        return !(ms >= from && ms <= to);
      });
      if (outside.length) problems.push(`${spec.table}.${column}: ${outside.length} value(s) outside the history window`);
    }
  }
  return problems;
}
