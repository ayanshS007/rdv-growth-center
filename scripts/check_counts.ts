/**
 * Prints, per table, the workbook's row counts next to the database's, for
 * dataset_id = 'campusfest_2025'. Exits 1 on any mismatch.
 *
 *   xlsx rows      data rows in the sheet
 *   exact copies   rows repeating an earlier id with identical values (stored once)
 *   xlsx distinct  rows that should be in the database
 *   db rows        rows in the table
 *   snapshot       rows in original_snapshot for the table
 *
 * --values also reads every row back and compares it field by field.
 *
 * Usage: npm run db:check-counts [-- --values]
 */
import { DATASET_ID, type DbRow, type ParsedTable, parseAttendeeWorkbook, rowKey } from "@/lib/import/attendee-workbook";

import { assertOk, createScriptSupabase } from "./lib/supabase";
import { readAttendeeWorkbook } from "./lib/workbook";

const PAGE_SIZE = 1000;

type Supabase = ReturnType<typeof createScriptSupabase>["supabase"];

async function countRows(supabase: Supabase, endpoint: string, table: string, filters: Record<string, string>) {
  let query = supabase.from(table).select("*", { count: "exact", head: true });
  for (const [column, value] of Object.entries(filters)) query = query.eq(column, value);
  const result = await query;
  assertOk(result, endpoint);
  return result.count ?? 0;
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T/;

/** Same value? Timestamps compare as instants, so "+05:30" and "+00:00" forms match. */
function sameValue(expected: DbRow[string], actual: unknown): boolean {
  if (typeof expected === "string" && TIMESTAMP.test(expected) && typeof actual === "string") {
    return Date.parse(expected) === Date.parse(actual);
  }
  return expected === actual;
}

/** A row's key with timestamps as instants, so workbook and database forms agree. */
function instantKey(spec: ParsedTable["spec"], row: DbRow): string {
  const normalized = Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k, typeof v === "string" && TIMESTAMP.test(v) ? String(Date.parse(v)) : v]),
  );
  return rowKey(spec, normalized);
}

async function compareValues(supabase: Supabase, restUrl: string, table: ParsedTable): Promise<string[]> {
  const { spec, rows } = table;
  const expected = new Map(rows.map((r) => [instantKey(spec, r), r]));
  const problems: string[] = [];
  const order = spec.key.length ? spec.key : ["dataset_id"];

  for (let from = 0; ; from += PAGE_SIZE) {
    let query = supabase.from(spec.table).select("*").eq("dataset_id", DATASET_ID);
    for (const column of order) query = query.order(column);
    const result = await query.range(from, from + PAGE_SIZE - 1);
    assertOk(result, `GET ${restUrl}/${spec.table}`);
    const page = (result.data ?? []) as DbRow[];
    for (const actual of page) {
      const key = instantKey(spec, actual);
      const want = expected.get(key);
      if (!want) {
        problems.push(`${spec.table} ${key}: in the database, not in the workbook`);
        continue;
      }
      expected.delete(key);
      for (const [column, value] of Object.entries(want)) {
        if (!sameValue(value, actual[column])) {
          problems.push(`${spec.table} ${key}.${column}: workbook ${JSON.stringify(value)}, database ${JSON.stringify(actual[column])}`);
        }
      }
    }
    if (page.length < PAGE_SIZE) break;
  }
  for (const key of expected.keys()) problems.push(`${spec.table} ${key}: in the workbook, not in the database`);
  return problems;
}

async function main() {
  const checkValues = process.argv.includes("--values");
  const tables = parseAttendeeWorkbook(await readAttendeeWorkbook(), DATASET_ID);
  const { supabase, restUrl } = createScriptSupabase({ editSource: "check", editedBy: "scripts/check_counts.ts" });

  const header = ["table", "sheet", "xlsx rows", "exact copies", "xlsx distinct", "db rows", "snapshot", "match"];
  const widths = [21, 25, 10, 13, 14, 8, 9, 5];
  const line = (cells: (string | number)[]) =>
    cells.map((c, i) => (i < 2 ? String(c).padEnd(widths[i]) : String(c).padStart(widths[i]))).join("  ");

  console.log(`Row counts for dataset_id = '${DATASET_ID}'\n`);
  console.log(line(header));
  console.log(line(widths.map((w) => "-".repeat(w))));

  let mismatches = 0;
  for (const table of tables) {
    const { spec, rows, sourceRows, exactCopies } = table;
    const db = await countRows(supabase, `GET ${restUrl}/${spec.table}`, spec.table, { dataset_id: DATASET_ID });
    const snapshot = await countRows(supabase, `GET ${restUrl}/original_snapshot`, "original_snapshot", {
      dataset_id: DATASET_ID,
      table_name: spec.table,
    });
    const ok = db === rows.length && snapshot === rows.length;
    if (!ok) mismatches++;
    console.log(
      line([
        spec.table,
        spec.sheet ?? "(owner_id pairs)",
        spec.sheet ? sourceRows : "-",
        spec.sheet ? exactCopies : "-",
        rows.length,
        db,
        snapshot,
        ok ? "yes" : "NO",
      ]),
    );
  }
  const total = (pick: (t: ParsedTable) => number) => tables.reduce((sum, t) => sum + pick(t), 0);
  console.log(line(widths.map((w) => "-".repeat(w))));
  console.log(
    line(["total (sheets)", "", total((t) => (t.spec.sheet ? t.sourceRows : 0)), total((t) => t.exactCopies), total((t) => t.rows.length), "", "", ""]),
  );

  if (checkValues) {
    console.log("\nComparing every field of every row...");
    const problems = (await Promise.all(tables.map((t) => compareValues(supabase, restUrl, t)))).flat();
    if (problems.length === 0) {
      console.log(`  All ${total((t) => t.rows.length)} rows match the workbook field by field.`);
    } else {
      mismatches++;
      console.log(`  ${problems.length} differences:`);
      for (const p of problems.slice(0, 25)) console.log(`    ${p}`);
      if (problems.length > 25) console.log(`    ... and ${problems.length - 25} more`);
    }
  }

  console.log(mismatches === 0 ? "\nAll tables match." : `\n${mismatches} mismatch(es).`);
  process.exit(mismatches === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`\nCheck failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
