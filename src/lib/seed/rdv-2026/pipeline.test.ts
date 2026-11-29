import { createHash } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import type { SqlRow, SqlRunner } from "@/lib/db/sql-runner";
import type { ParsedTable } from "@/lib/import/attendee-workbook";
import type { Vocabulary } from "@/lib/seed/vocabulary";
import { loadCampusfestWorkbook } from "@/test/campusfest-workbook";
import { RDV_2026_PLAN as plan } from "@config/rdv_2026_plan";

import { MAX_ROWS_PER_STATEMENT, SEEDED_TABLES, seedRdv2026 } from "./pipeline";

/**
 * A SqlRunner that answers like the database (campusfest_2025 from the
 * workbook) and records every statement the seed sends.
 */
function fakeRunner(tables: ParsedTable[], vocabulary: Vocabulary) {
  const sent: string[] = [];
  const latestTargets = tables.find((t) => t.spec.table === "targets")!.rows.at(-1)!;
  const runner: SqlRunner = {
    via: "management-api",
    target: "fake",
    async query<T = SqlRow>(sql: string): Promise<T[]> {
      sent.push(sql);
      const tag = /^-- seed:([a-z-]+)/.exec(sql)?.[1];
      switch (tag) {
        case "vocabulary":
          return [
            { vocabulary: { enums: vocabulary.enums, first_names: vocabulary.firstNames, last_names: vocabulary.lastNames } },
          ] as T[];
        case "campusfest-targets":
          return [latestTargets] as T[];
        case "stage":
        case "vacuum":
          return [];
        case "apply":
          return [{ counts: { people: 1 } }] as T[];
        default:
          throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
      }
    },
    async close() {},
  };
  return { runner, sent };
}

let tables: ParsedTable[];
let vocabulary: Vocabulary;

beforeAll(async () => {
  ({ tables, vocabulary } = await loadCampusfestWorkbook());
}, 60_000);

async function runSeed() {
  const { runner, sent } = fakeRunner(tables, vocabulary);
  const result = await seedRdv2026(runner, { plan, editedBy: "test", runId: "test-run", concurrency: 1 });
  return { result, sent, sqlHash: createHash("sha256").update(sent.join("\n;;\n")).digest("hex") };
}

describe("seedRdv2026", () => {
  it("gives an identical content hash, and sends identical SQL, when run twice", async () => {
    const first = await runSeed();
    const second = await runSeed();
    expect(second.result.contentHash).toBe(first.result.contentHash);
    expect(second.sqlHash).toBe(first.sqlHash);
  }, 120_000);

  it("reads campusfest_2025 but never writes it, and loads rdv_2026_plan in one apply call", async () => {
    const { sent } = await runSeed();
    const tagOf = (sql: string) => /^-- seed:([a-z-]+)/.exec(sql)?.[1];
    const writes = sent.filter((sql) => tagOf(sql) === "stage" || tagOf(sql) === "apply");
    for (const sql of writes) expect(sql).not.toContain("campusfest_2025");
    const applies = sent.filter((sql) => tagOf(sql) === "apply");
    expect(applies).toHaveLength(1);
    expect(applies[0]).toContain("private.apply_simulated_seed('rdv_2026_plan', 'test-run', 'test')");
    // The load runs after every chunk is staged, then each rewritten table is vacuumed.
    const tags = sent.map(tagOf);
    const applyAt = tags.indexOf("apply");
    expect(tags.slice(0, applyAt).every((t) => t !== "vacuum")).toBe(true);
    expect(tags.slice(applyAt + 1).every((t) => t === "vacuum")).toBe(true);
    expect(sent.filter((sql) => tagOf(sql) === "vacuum").map((sql) => sql.split("\n")[1])).toEqual(
      SEEDED_TABLES.map((t) => `vacuum (full, analyze) ${t}`),
    );
  }, 120_000);

  it("never puts more than 1,000 rows in one INSERT", async () => {
    const { sent } = await runSeed();
    const inserts = sent.filter((sql) => sql.startsWith("-- seed:stage")).flatMap((sql) => sql.split("\n").slice(1));
    expect(inserts.length).toBeGreaterThan(0);
    for (const insert of inserts) {
      const json = /, '(\[.*\])'::jsonb\)/.exec(insert)![1].replaceAll("''", "'");
      expect((JSON.parse(json) as unknown[]).length).toBeLessThanOrEqual(MAX_ROWS_PER_STATEMENT);
    }
  }, 120_000);
});
