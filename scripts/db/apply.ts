/**
 * Applies supabase/migrations/*.sql in filename order, each in its own
 * transaction, and records it in public.schema_migrations. Migrations already
 * recorded are skipped; one whose file changed after it was applied stops the
 * run (write a new migration instead of editing an applied one).
 *
 * Usage:
 *   npm run db:apply                       # Management API if its token is set, else DATABASE_URL
 *   npm run db:apply -- --via=postgres     # force DATABASE_URL (laptop or CI)
 *   npm run db:apply -- --dry-run          # list what would run
 *
 * In a Claude Code cloud session, prefix with NODE_USE_ENV_PROXY=1.
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import {
  type AppliedMigration,
  BOOTSTRAP_SQL,
  buildApplySql,
  parseMigrationFile,
  planMigrations,
} from "@/lib/db/migrations";

import { createRunnerFromEnv, exitWithError, parseViaFlag } from "../lib/runner";

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, "../../supabase/migrations");

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const runner = await createRunnerFromEnv(parseViaFlag(argv));
  console.log(`Applying migrations via ${runner.via} (${runner.target})`);

  try {
    const filenames = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
    const files = await Promise.all(
      filenames.map(async (f) => parseMigrationFile(f, await readFile(path.join(MIGRATIONS_DIR, f), "utf8"))),
    );

    // A dry run changes nothing: it reads the bookkeeping table only if it exists.
    const [{ exists }] = await runner.query<{ exists: boolean }>(
      "select to_regclass('public.schema_migrations') is not null as exists",
    );
    if (!exists && !dryRun) await runner.query(BOOTSTRAP_SQL);
    const applied =
      exists || !dryRun
        ? await runner.query<AppliedMigration & { name: string }>(
            "select version, name, checksum from public.schema_migrations order by version",
          )
        : [];
    const plan = planMigrations(files, applied);

    const changed = plan.filter((p) => p.status === "changed");
    if (changed.length > 0) {
      throw new Error(
        `These migrations changed after they were applied: ${changed.map((c) => c.migration.filename).join(", ")}. ` +
          "Revert the edits and put the change in a new migration file.",
      );
    }
    const unknown = applied.filter((a) => !files.some((f) => f.version === a.version));
    for (const a of unknown) console.warn(`  ! ${a.version}_${a.name} is recorded as applied but has no file here`);

    let ran = 0;
    for (const item of plan) {
      const { filename } = item.migration;
      if (item.status === "applied") {
        console.log(`  skip   ${filename} (already applied)`);
        continue;
      }
      if (dryRun) {
        console.log(`  would apply ${filename}`);
        continue;
      }
      const started = performance.now();
      await runner.query(buildApplySql(item.migration, runner.via));
      ran++;
      console.log(`  apply  ${filename} (${Math.round(performance.now() - started)} ms)`);
    }

    console.log(
      dryRun
        ? `\nDry run: ${plan.filter((p) => p.status === "pending").length} migration(s) pending.`
        : `\nDone: ${ran} applied, ${plan.length - ran} already up to date.`,
    );
  } finally {
    await runner.close();
  }
}

main().catch(exitWithError);
