import { createHash } from "node:crypto";

import { sqlLiteral } from "@/lib/db/sql-runner";

/**
 * Pure planning logic for scripts/db/apply.ts: which migration files are new,
 * already applied, or changed after they were applied.
 */

/** "20261129130000_source_tables.sql" -> version "20261129130000", name "source_tables". */
const MIGRATION_FILE = /^(\d{14})_([a-z0-9_]+)\.sql$/;

export interface MigrationFile {
  version: string;
  name: string;
  filename: string;
  sql: string;
  checksum: string;
}

export interface AppliedMigration {
  version: string;
  checksum: string;
}

export type MigrationPlanItem =
  | { status: "pending"; migration: MigrationFile }
  | { status: "applied"; migration: MigrationFile }
  | { status: "changed"; migration: MigrationFile; appliedChecksum: string };

export function checksum(sql: string): string {
  return createHash("sha256").update(sql).digest("hex");
}

export function parseMigrationFile(filename: string, sql: string): MigrationFile {
  const match = MIGRATION_FILE.exec(filename);
  if (!match) {
    throw new Error(
      `Migration file "${filename}" must be named <14-digit timestamp>_<lower_snake_name>.sql`,
    );
  }
  return { version: match[1], name: match[2], filename, sql, checksum: checksum(sql) };
}

/** Orders files by version and marks each pending, applied or changed. */
export function planMigrations(
  files: MigrationFile[],
  applied: AppliedMigration[],
): MigrationPlanItem[] {
  const versions = new Set<string>();
  for (const file of files) {
    if (versions.has(file.version)) throw new Error(`Two migration files share version ${file.version}`);
    versions.add(file.version);
  }

  const appliedByVersion = new Map(applied.map((a) => [a.version, a.checksum]));
  return [...files]
    .sort((a, b) => a.version.localeCompare(b.version))
    .map((migration): MigrationPlanItem => {
      const appliedChecksum = appliedByVersion.get(migration.version);
      if (appliedChecksum === undefined) return { status: "pending", migration };
      if (appliedChecksum !== migration.checksum) return { status: "changed", migration, appliedChecksum };
      return { status: "applied", migration };
    });
}

/** Creates the bookkeeping table. Safe to run every time. */
export const BOOTSTRAP_SQL = `
create table if not exists public.schema_migrations (
  version     text primary key,
  name        text not null,
  checksum    text not null,
  applied_at  timestamptz not null default now(),
  applied_via text not null
);
comment on table public.schema_migrations is 'Migrations applied by scripts/db/apply.ts.';
alter table public.schema_migrations enable row level security;
revoke all on public.schema_migrations from anon, authenticated;
grant select, insert, update, delete on public.schema_migrations to service_role;
`;

/** The migration and its bookkeeping row, in one transaction: both happen or neither. */
export function buildApplySql(migration: MigrationFile, via: string): string {
  return [
    "begin;",
    migration.sql,
    ";",
    `insert into public.schema_migrations (version, name, checksum, applied_via) values (${[
      migration.version,
      migration.name,
      migration.checksum,
      via,
    ]
      .map(sqlLiteral)
      .join(", ")});`,
    "commit;",
  ].join("\n");
}
