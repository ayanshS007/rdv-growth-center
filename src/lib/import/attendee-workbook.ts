/**
 * Turns the RISA "Attendee Dataset.xlsx" into rows for the source tables.
 *
 * Rules (from the workbook's "Read me" sheet):
 * - Timestamps are IST. Excel stores them without a zone, so each value is
 *   read as Asia/Kolkata wall time and written with an explicit +05:30.
 * - Some records repeat with the same stable ID after an import retry. Exact
 *   copies are kept once; an ID that repeats with different values is an error.
 * - There is no team sheet: owners are the distinct owner_id/owner_name pairs.
 *
 * Pure: takes already-read sheets, so the importer, the count check, the
 * data-dictionary generator and the tests all share it.
 */

export type CellValue = string | number | boolean | Date | null;
export interface WorkbookSheet {
  sheet: string;
  data: CellValue[][];
}

export type ColumnType = "text" | "integer" | "bigint" | "date" | "timestamptz" | "boolean";

export type SourceTable =
  | "event"
  | "targets"
  | "owners"
  | "campaigns"
  | "daily_marketing"
  | "people"
  | "interactions"
  | "registrations"
  | "registration_history"
  | "checkins";

export interface TableSpec {
  table: SourceTable;
  /** Workbook sheet, or null for a table derived from other sheets. */
  sheet: string | null;
  /** The source file name the "Field guide" sheet uses for this table. */
  sourceFile: string | null;
  /** Source id columns (besides dataset_id). Empty: one row per dataset. */
  key: string[];
  /** Every column, in sheet order, with its database type. */
  columns: Record<string, ColumnType>;
}

export const IST_OFFSET = "+05:30";
export const DATASET_ID = "campusfest_2025";

/** In import order: a table comes after every table it references. */
export const SOURCE_TABLES: TableSpec[] = [
  {
    table: "event",
    sheet: "Event",
    sourceFile: "event.csv",
    key: [],
    columns: {
      event_name: "text",
      history_start: "date",
      history_end: "date",
      event_starts_at: "timestamptz",
      event_ends_at: "timestamptz",
      timezone: "text",
      currency: "text",
      fictional: "boolean",
    },
  },
  {
    table: "targets",
    sheet: "Targets",
    sourceFile: "targets.csv",
    key: ["effective_at"],
    columns: {
      effective_at: "timestamptz",
      identified_external_people_goal: "integer",
      registration_goal: "integer",
      unique_external_visitors_goal: "integer",
      marketing_budget_inr: "bigint",
      target_version: "text",
    },
  },
  {
    table: "owners",
    sheet: null,
    sourceFile: null,
    key: ["owner_id"],
    columns: { owner_id: "text", owner_name: "text" },
  },
  {
    table: "campaigns",
    sheet: "Campaigns",
    sourceFile: "campaigns.csv",
    key: ["campaign_id"],
    columns: {
      campaign_name: "text",
      channel: "text",
      target_audience: "text",
      objective: "text",
      owner_name: "text",
      created_at: "timestamptz",
      planned_start_at: "timestamptz",
      planned_end_at: "timestamptz",
      campaign_id: "text",
      owner_id: "text",
    },
  },
  {
    table: "people",
    sheet: "People",
    sourceFile: "people.csv",
    key: ["person_id"],
    columns: {
      person_name: "text",
      person_type: "text",
      first_seen_at: "timestamptz",
      first_touch_source: "text",
      first_campaign_name: "text",
      owner_name: "text",
      person_id: "text",
      first_campaign_id: "text",
      owner_id: "text",
    },
  },
  {
    table: "daily_marketing",
    sheet: "Daily Marketing",
    sourceFile: "campaign_daily.csv",
    key: ["activity_id"],
    columns: {
      campaign_name: "text",
      owner_name: "text",
      activity_date: "date",
      impressions: "integer",
      clicks: "integer",
      reported_reach: "integer",
      landing_page_sessions: "integer",
      registration_starts: "integer",
      marketing_spend_inr: "bigint",
      platform: "text",
      activity_id: "text",
      campaign_id: "text",
      owner_id: "text",
    },
  },
  {
    table: "interactions",
    sheet: "Interest and Engagement",
    sourceFile: "lead_interactions.csv",
    key: ["interaction_id"],
    columns: {
      person_name: "text",
      campaign_name: "text",
      owner_name: "text",
      occurred_at: "timestamptz",
      event_type: "text",
      detail: "text",
      interaction_id: "text",
      person_id: "text",
      campaign_id: "text",
      owner_id: "text",
    },
  },
  {
    table: "registrations",
    sheet: "Registrations",
    sourceFile: "registrations.csv",
    key: ["registration_id"],
    columns: {
      person_name: "text",
      campaign_name: "text",
      owner_name: "text",
      registered_at: "timestamptz",
      registration_id: "text",
      person_id: "text",
      campaign_id: "text",
      owner_id: "text",
    },
  },
  {
    table: "registration_history",
    sheet: "Registration History",
    sourceFile: "registration_history.csv",
    key: ["history_id"],
    columns: {
      person_name: "text",
      campaign_name: "text",
      owner_name: "text",
      effective_at: "timestamptz",
      status: "text",
      history_id: "text",
      registration_id: "text",
      person_id: "text",
      campaign_id: "text",
      owner_id: "text",
    },
  },
  {
    table: "checkins",
    sheet: "Check-ins",
    sourceFile: "checkins.csv",
    key: ["event_id"],
    columns: {
      person_name: "text",
      campaign_name: "text",
      owner_name: "text",
      occurred_at: "timestamptz",
      result: "text",
      verification: "text",
      source: "text",
      event_id: "text",
      person_id: "text",
      registration_id: "text",
      campaign_id: "text",
      owner_id: "text",
    },
  },
];

export type DbValue = string | number | boolean | null;
export type DbRow = Record<string, DbValue>;

export interface ParsedTable {
  spec: TableSpec;
  rows: DbRow[];
  /** Data rows in the sheet (header and blank rows excluded). For owners: distinct pairs found. */
  sourceRows: number;
  /** Rows dropped because an earlier row had the same id and identical values. */
  exactCopies: number;
}

export class WorkbookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkbookError";
  }
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/**
 * Excel datetimes are fractional days, so a value can come back a millisecond
 * off (19:59:59.999 for 20:00:00). The source has whole seconds only, so round.
 */
function roundToSecond(date: Date): Date {
  return new Date(Math.round(date.getTime() / 1000) * 1000);
}

/** The cell's UTC fields hold the IST wall time: "2025-04-12T15:21:35+05:30". */
export function toIstTimestamp(date: Date): string {
  const d = roundToSecond(date);
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${IST_OFFSET}`
  );
}

export function toIsoDate(date: Date): string {
  const d = roundToSecond(date);
  if (d.getUTCHours() || d.getUTCMinutes() || d.getUTCSeconds()) {
    throw new WorkbookError(`expected a date without a time, got ${d.toISOString()}`);
  }
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function isBlank(value: CellValue | undefined): boolean {
  return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
}

export function convertCell(value: CellValue | undefined, type: ColumnType): DbValue {
  if (isBlank(value)) return null;
  const fail = (expected: string): never => {
    throw new WorkbookError(`expected ${expected}, got ${typeof value} ${JSON.stringify(value)}`);
  };
  switch (type) {
    case "text":
      return typeof value === "string" ? value : fail("text");
    case "integer":
    case "bigint":
      return typeof value === "number" && Number.isInteger(value) ? value : fail("a whole number");
    case "boolean":
      return typeof value === "boolean" ? value : fail("true/false");
    case "date":
      return value instanceof Date ? toIsoDate(value) : fail("a date");
    case "timestamptz":
      return value instanceof Date ? toIstTimestamp(value) : fail("a date-time");
  }
}

export function rowKey(spec: TableSpec, row: DbRow): string {
  return spec.key.length === 0 ? String(row.dataset_id) : spec.key.map((k) => String(row[k])).join("|");
}

function parseSheet(spec: TableSpec, sheet: WorkbookSheet, datasetId: string): ParsedTable {
  const rows = sheet.data.filter((r) => r.some((c) => !isBlank(c)));
  const header = (rows[0] ?? []).map((h) => (typeof h === "string" ? h.trim() : h));
  while (header.length > 0 && isBlank(header.at(-1) ?? null)) header.pop();

  const expected = Object.keys(spec.columns);
  if (header.join(",") !== expected.join(",")) {
    throw new WorkbookError(
      `Sheet "${sheet.sheet}" columns changed.\n  expected: ${expected.join(", ")}\n  found:    ${header.join(", ")}`,
    );
  }

  const byKey = new Map<string, DbRow>();
  let exactCopies = 0;
  rows.slice(1).forEach((cells, index) => {
    const row: DbRow = { dataset_id: datasetId, is_simulated: false };
    expected.forEach((column, i) => {
      try {
        row[column] = convertCell(cells[i], spec.columns[column]);
      } catch (err) {
        throw new WorkbookError(`Sheet "${sheet.sheet}" row ${index + 2}, column ${column}: ${(err as Error).message}`);
      }
    });
    for (const k of spec.key) {
      if (row[k] === null) throw new WorkbookError(`Sheet "${sheet.sheet}" row ${index + 2}: ${k} is empty`);
    }

    const key = rowKey(spec, row);
    const earlier = byKey.get(key);
    if (!earlier) {
      byKey.set(key, row);
    } else if (JSON.stringify(earlier) === JSON.stringify(row)) {
      exactCopies++;
    } else {
      throw new WorkbookError(
        `Sheet "${sheet.sheet}": id ${key} appears twice with different values (row ${index + 2}). Only exact copies may repeat.`,
      );
    }
  });

  return { spec, rows: [...byKey.values()], sourceRows: rows.length - 1, exactCopies };
}

function deriveOwners(spec: TableSpec, parsed: ParsedTable[], datasetId: string): ParsedTable {
  const names = new Map<string, string>();
  for (const table of parsed) {
    for (const row of table.rows) {
      const id = row.owner_id;
      const name = row.owner_name;
      if (typeof id !== "string" || typeof name !== "string") continue;
      const known = names.get(id);
      if (known !== undefined && known !== name) {
        throw new WorkbookError(`owner_id ${id} has two names: "${known}" and "${name}"`);
      }
      names.set(id, name);
    }
  }
  const rows = [...names.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([owner_id, owner_name]): DbRow => ({ dataset_id: datasetId, is_simulated: false, owner_id, owner_name }));
  return { spec, rows, sourceRows: rows.length, exactCopies: 0 };
}

/** Parses every source table, in SOURCE_TABLES (import) order. */
export function parseAttendeeWorkbook(sheets: WorkbookSheet[], datasetId = DATASET_ID): ParsedTable[] {
  const bySheet = new Map(sheets.map((s) => [s.sheet, s]));
  const parsed: ParsedTable[] = [];
  for (const spec of SOURCE_TABLES) {
    if (spec.sheet === null) continue;
    const sheet = bySheet.get(spec.sheet);
    if (!sheet) throw new WorkbookError(`Sheet "${spec.sheet}" is missing from the workbook`);
    parsed.push(parseSheet(spec, sheet, datasetId));
  }

  const ownersSpec = SOURCE_TABLES.find((s) => s.table === "owners")!;
  const owners = deriveOwners(ownersSpec, parsed, datasetId);
  return SOURCE_TABLES.map((spec) => (spec.table === "owners" ? owners : parsed.find((p) => p.spec === spec)!));
}

export interface FieldGuideEntry {
  sourceFile: string;
  field: string;
  dataType: string;
  meaning: string;
}

/** Reads a two-or-more column sheet with a header row into string records. */
function readTextSheet(sheets: WorkbookSheet[], name: string): string[][] {
  const sheet = sheets.find((s) => s.sheet === name);
  if (!sheet) throw new WorkbookError(`Sheet "${name}" is missing from the workbook`);
  return sheet.data
    .filter((r) => r.some((c) => !isBlank(c)))
    .slice(1)
    .map((r) => r.map((c) => (c === null ? "" : String(c))));
}

export function parseFieldGuide(sheets: WorkbookSheet[]): FieldGuideEntry[] {
  return readTextSheet(sheets, "Field guide").map(([sourceFile, field, dataType, meaning]) => ({
    sourceFile,
    field,
    dataType,
    meaning,
  }));
}

export function parseReadMe(sheets: WorkbookSheet[]): { topic: string; description: string }[] {
  return readTextSheet(sheets, "Read me").map(([topic, description]) => ({ topic, description }));
}
