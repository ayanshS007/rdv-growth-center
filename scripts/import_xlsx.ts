/**
 * Imports data/raw/Attendee Dataset.xlsx into dataset_id = 'campusfest_2025'
 * through the Supabase API (HTTPS, SUPABASE_SECRET_KEY).
 *
 * - Idempotent: upserts on (dataset_id, <the dataset's own id>), in batches of
 *   500, so re-running it changes nothing (and restores imported values).
 * - Exact repeated source rows (import copies, per the "Read me" sheet) are
 *   stored once; an id repeated with different values stops the import.
 * - Writes the untouched rows to original_snapshot, which reset_dataset() uses.
 * - Sends x-edit-source: import, so these writes are not logged as edits.
 *
 * Usage: npm run db:import   (in a Claude Code cloud session: NODE_USE_ENV_PROXY=1 npm run db:import)
 */
import { DATASET_ID, type DbRow, parseAttendeeWorkbook, rowKey } from "@/lib/import/attendee-workbook";

import { assertOk, createScriptSupabase } from "./lib/supabase";
import { WORKBOOK_PATH, readAttendeeWorkbook } from "./lib/workbook";

const BATCH_SIZE = 500;

function batches<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function main() {
  console.log(`Reading ${WORKBOOK_PATH}`);
  const tables = parseAttendeeWorkbook(await readAttendeeWorkbook(), DATASET_ID);
  const { supabase, restUrl } = createScriptSupabase({ editSource: "import", editedBy: "scripts/import_xlsx.ts" });

  console.log(`Importing into dataset_id = '${DATASET_ID}' through ${restUrl}\n`);
  for (const { spec, rows, sourceRows, exactCopies } of tables) {
    const started = performance.now();
    const onConflict = ["dataset_id", ...spec.key].join(",");
    const endpoint = `POST ${restUrl}/${spec.table}`;
    for (const batch of batches(rows, BATCH_SIZE)) {
      assertOk(await supabase.from(spec.table).upsert(batch, { onConflict }), endpoint);
    }
    const note = spec.sheet === null ? "(derived from owner_id/owner_name pairs)" : `from ${sourceRows} sheet rows`;
    console.log(
      `  ${spec.table.padEnd(22)} ${String(rows.length).padStart(6)} rows ${note}` +
        `${exactCopies ? `, ${exactCopies} exact copies skipped` : ""} (${Math.round(performance.now() - started)} ms)`,
    );
  }

  const snapshot = tables.flatMap(({ spec, rows }) =>
    rows.map((row: DbRow) => ({ dataset_id: DATASET_ID, table_name: spec.table, row_key: rowKey(spec, row), row_data: row })),
  );
  const started = performance.now();
  for (const batch of batches(snapshot, BATCH_SIZE)) {
    assertOk(
      await supabase.from("original_snapshot").upsert(batch, { onConflict: "dataset_id,table_name,row_key" }),
      `POST ${restUrl}/original_snapshot`,
    );
  }
  console.log(
    `\n  original_snapshot      ${String(snapshot.length).padStart(6)} rows (${Math.round(performance.now() - started)} ms)`,
  );
  console.log("\nImport complete. Run npm run db:check-counts to compare with the workbook.");
}

main().catch((err) => {
  console.error(`\nImport failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
