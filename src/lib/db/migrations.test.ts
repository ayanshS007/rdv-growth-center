import { describe, expect, it } from "vitest";

import { buildApplySql, checksum, parseMigrationFile, planMigrations } from "@/lib/db/migrations";

const file = (name: string, sql = `select '${name}';`) => parseMigrationFile(name, sql);

describe("parseMigrationFile", () => {
  it("reads version and name from <timestamp>_<name>.sql", () => {
    expect(file("20261129130000_source_tables.sql")).toMatchObject({
      version: "20261129130000",
      name: "source_tables",
    });
  });

  it("rejects other names", () => {
    expect(() => file("001_init.sql")).toThrow(/must be named/);
    expect(() => file("20261129130000_Bad-Name.sql")).toThrow(/must be named/);
  });
});

describe("planMigrations", () => {
  const a = file("20261129130000_a.sql");
  const b = file("20261129130100_b.sql");
  const c = file("20261129130200_c.sql");

  it("orders by version and skips what is applied", () => {
    const plan = planMigrations([c, a, b], [{ version: a.version, checksum: a.checksum }]);
    expect(plan.map((p) => `${p.migration.name}:${p.status}`)).toEqual(["a:applied", "b:pending", "c:pending"]);
  });

  it("flags a migration edited after it was applied", () => {
    const plan = planMigrations([a], [{ version: a.version, checksum: checksum("something else") }]);
    expect(plan[0].status).toBe("changed");
  });

  it("refuses two files with one version", () => {
    expect(() => planMigrations([a, file("20261129130000_dup.sql")], [])).toThrow(/share version/);
  });
});

describe("buildApplySql", () => {
  it("wraps the migration and its bookkeeping row in one transaction", () => {
    const sql = buildApplySql(file("20261129130000_a.sql", "create table t (x int);"), "management-api");
    expect(sql.startsWith("begin;\ncreate table t (x int);")).toBe(true);
    expect(sql).toMatch(/insert into public\.schema_migrations .* values \('20261129130000', 'a', '[0-9a-f]{64}', 'management-api'\);\ncommit;$/);
  });
});
