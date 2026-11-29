import path from "node:path";

import readXlsxFile from "read-excel-file/node";
import { beforeAll, describe, expect, it } from "vitest";

import {
  type ParsedTable,
  SOURCE_TABLES,
  type WorkbookSheet,
  parseAttendeeWorkbook,
  parseFieldGuide,
} from "@/lib/import/attendee-workbook";

// Regression test on the real RISA workbook: known campusfest_2025 values.
const WORKBOOK = path.resolve(import.meta.dirname, "../../../data/raw/Attendee Dataset.xlsx");

let sheets: WorkbookSheet[];
let tables: Map<string, ParsedTable>;

beforeAll(async () => {
  sheets = (await readXlsxFile(WORKBOOK)) as WorkbookSheet[];
  tables = new Map(parseAttendeeWorkbook(sheets).map((t) => [t.spec.table, t]));
}, 30_000);

const row = (table: string, column: string, id: string) =>
  tables.get(table)!.rows.find((r) => r[column] === id)!;

describe("Attendee Dataset.xlsx", () => {
  it("has the known row counts and import copies per table", () => {
    const summary = Object.fromEntries(
      [...tables].map(([name, t]) => [name, [t.sourceRows, t.exactCopies, t.rows.length]]),
    );
    expect(summary).toEqual({
      event: [1, 0, 1],
      targets: [2, 0, 2],
      owners: [4, 0, 4],
      campaigns: [7, 0, 7],
      people: [3685, 0, 3685],
      daily_marketing: [483, 2, 481],
      interactions: [11650, 0, 11650],
      registrations: [2840, 0, 2840],
      registration_history: [5911, 4, 5907],
      checkins: [3390, 20, 3370],
    });
  });

  it("reads the event window and both target versions", () => {
    expect(tables.get("event")!.rows[0]).toMatchObject({
      event_name: "CampusFest 2025",
      history_start: "2025-01-15",
      history_end: "2025-04-20",
      event_starts_at: "2025-04-12T10:00:00+05:30",
      event_ends_at: "2025-04-13T20:00:00+05:30",
    });
    expect(tables.get("targets")!.rows.map((r) => [r.effective_at, r.marketing_budget_inr, r.registration_goal])).toEqual([
      ["2025-01-15T09:00:00+05:30", 240000, 2800],
      ["2025-03-15T09:00:00+05:30", 300000, 3200],
    ]);
  });

  it("keeps second-level timestamps and unattributed check-ins", () => {
    expect(row("checkins", "event_id", "CHK000001")).toMatchObject({
      occurred_at: "2025-04-12T15:21:35+05:30",
      source: "manual",
      registration_id: "R0002",
    });
    const unattributed = tables.get("checkins")!.rows.filter((r) => r.campaign_id === null);
    expect(unattributed).toHaveLength(170);
  });

  it("names the four owners", () => {
    expect(tables.get("owners")!.rows.map((r) => `${r.owner_id} ${r.owner_name}`)).toEqual([
      "T03 Meera Iyer",
      "T04 Arjun Verma",
      "T05 Nisha Rao",
      "T06 Dev Malhotra",
    ]);
  });

  it("has a Field guide entry for every imported column, and no others", () => {
    const guide = parseFieldGuide(sheets);
    expect(guide).toHaveLength(86);
    for (const spec of SOURCE_TABLES.filter((s) => s.sourceFile)) {
      const documented = guide.filter((g) => g.sourceFile === spec.sourceFile).map((g) => g.field).sort();
      expect(documented, spec.sourceFile!).toEqual(Object.keys(spec.columns).sort());
    }
  });
});
