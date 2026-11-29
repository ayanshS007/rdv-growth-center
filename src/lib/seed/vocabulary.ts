import { sqlLiteral } from "@/lib/db/sql-runner";
import type { ParsedTable } from "@/lib/import/attendee-workbook";

/**
 * The values a simulated dataset may use in its enum-like columns, taken
 * from the real campusfest_2025 data so the metrics layer works on both
 * datasets unchanged. Display-name pools come from there too.
 */

export const ENUM_COLUMNS = [
  { key: "person_type", table: "people", column: "person_type" },
  { key: "first_touch_source", table: "people", column: "first_touch_source" },
  { key: "event_type", table: "interactions", column: "event_type" },
  { key: "status", table: "registration_history", column: "status" },
  { key: "result", table: "checkins", column: "result" },
  { key: "verification", table: "checkins", column: "verification" },
  { key: "source", table: "checkins", column: "source" },
  { key: "platform", table: "daily_marketing", column: "platform" },
  { key: "channel", table: "campaigns", column: "channel" },
] as const;

export type EnumKey = (typeof ENUM_COLUMNS)[number]["key"];

export interface Vocabulary {
  enums: Record<EnumKey, string[]>;
  firstNames: string[];
  lastNames: string[];
}

/** Distinct, sorted by code point, so the database and the workbook give the same lists. */
function normalize(values: Iterable<unknown>): string[] {
  const set = new Set<string>();
  for (const v of values) if (typeof v === "string" && v.trim() !== "") set.add(v);
  return [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function splitName(name: string): [string, string] {
  const space = name.indexOf(" ");
  return space < 0 ? [name, ""] : [name.slice(0, space), name.slice(space + 1)];
}

/** One query that returns the vocabulary of a dataset as a single JSON value. Tagged for the test runner. */
export function vocabularySql(datasetId: string): string {
  const ds = sqlLiteral(datasetId);
  const enums = ENUM_COLUMNS.map(
    ({ key, table, column }) =>
      `'${key}', (select coalesce(jsonb_agg(distinct ${column}), '[]') from public.${table} where dataset_id = ${ds})`,
  ).join(",\n    ");
  return `-- seed:vocabulary
select jsonb_build_object(
  'enums', jsonb_build_object(
    ${enums}),
  'first_names', (select coalesce(jsonb_agg(distinct split_part(person_name, ' ', 1)), '[]') from public.people where dataset_id = ${ds}),
  'last_names', (select coalesce(jsonb_agg(distinct substr(person_name, strpos(person_name, ' ') + 1)), '[]') from public.people where dataset_id = ${ds} and strpos(person_name, ' ') > 0)
) as vocabulary`;
}

export function parseVocabulary(value: unknown): Vocabulary {
  const v = (typeof value === "string" ? JSON.parse(value) : value) as {
    enums: Record<string, unknown[]>;
    first_names: unknown[];
    last_names: unknown[];
  };
  const enums = Object.fromEntries(ENUM_COLUMNS.map(({ key }) => [key, normalize(v.enums?.[key] ?? [])])) as Record<
    EnumKey,
    string[]
  >;
  return { enums, firstNames: normalize(v.first_names ?? []), lastNames: normalize(v.last_names ?? []) };
}

/** The same vocabulary, from parsed workbook tables (used by tests, which have no database). */
export function vocabularyFromTables(tables: readonly ParsedTable[]): Vocabulary {
  const rows = (table: string) => tables.find((t) => t.spec.table === table)?.rows ?? [];
  const enums = Object.fromEntries(
    ENUM_COLUMNS.map(({ key, table, column }) => [key, normalize(rows(table).map((r) => r[column]))]),
  ) as Record<EnumKey, string[]>;
  const names = rows("people").map((r) => String(r.person_name));
  return {
    enums,
    firstNames: normalize(names.map((n) => splitName(n)[0])),
    lastNames: normalize(names.filter((n) => n.includes(" ")).map((n) => splitName(n)[1])),
  };
}

export class VocabularyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VocabularyError";
  }
}

/** Returns `value` if campusfest_2025 uses it in that column; throws otherwise. */
export function requireValue(vocabulary: Vocabulary, key: EnumKey, value: string): string {
  if (!vocabulary.enums[key].includes(value)) {
    throw new VocabularyError(
      `"${value}" is not a ${key} value in campusfest_2025 (allowed: ${vocabulary.enums[key].join(", ") || "none"})`,
    );
  }
  return value;
}
