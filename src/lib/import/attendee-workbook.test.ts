import { describe, expect, it } from "vitest";

import {
  type CellValue,
  SOURCE_TABLES,
  WorkbookError,
  convertCell,
  parseAttendeeWorkbook,
  toIsoDate,
  toIstTimestamp,
} from "@/lib/import/attendee-workbook";

/** A cell the way read-excel-file returns it: the IST wall time in the UTC fields. */
const ist = (iso: string) => new Date(`${iso}Z`);

describe("cell conversion", () => {
  it("writes IST wall time with an explicit +05:30", () => {
    expect(toIstTimestamp(ist("2025-04-12T15:21:35"))).toBe("2025-04-12T15:21:35+05:30");
  });

  it("rounds Excel float error to the whole second", () => {
    expect(toIstTimestamp(ist("2025-04-13T19:59:59.999"))).toBe("2025-04-13T20:00:00+05:30");
    expect(toIstTimestamp(ist("2025-04-12T11:29:49.001"))).toBe("2025-04-12T11:29:49+05:30");
  });

  it("keeps dates as dates and rejects a date with a time", () => {
    expect(toIsoDate(ist("2025-01-20T00:00:00"))).toBe("2025-01-20");
    expect(() => toIsoDate(ist("2025-01-20T09:00:00"))).toThrow(WorkbookError);
  });

  it("converts by column type and treats blanks as null", () => {
    expect(convertCell(1400, "bigint")).toBe(1400);
    expect(convertCell(-3000, "bigint")).toBe(-3000);
    expect(convertCell("  ", "text")).toBeNull();
    expect(convertCell(null, "timestamptz")).toBeNull();
    expect(() => convertCell(1.5, "integer")).toThrow(/whole number/);
    expect(() => convertCell("C01", "integer")).toThrow(WorkbookError);
  });
});

// A minimal workbook: real headers, a few rows per sheet.
function header(sheet: string): string[] {
  return Object.keys(SOURCE_TABLES.find((s) => s.sheet === sheet)!.columns);
}

function workbook(overrides: Record<string, CellValue[][]> = {}) {
  const campaign: CellValue[] = ["Paid Social", "paid_social", "aud", "obj", "Arjun Verma", ist("2025-01-15T09:00:00"), ist("2025-02-01T09:00:00"), ist("2025-04-13T20:00:00"), "C02", "T04"];
  const daily = (id: string, spend: number): CellValue[] => ["Paid Social", "Arjun Verma", ist("2025-02-01T00:00:00"), 10, 1, 8, 1, 0, spend, "paid platform", id, "C02", "T04"];
  const sheets: Record<string, CellValue[][]> = {
    Event: [header("Event"), ["CampusFest 2025", ist("2025-01-15T00:00:00"), ist("2025-04-20T00:00:00"), ist("2025-04-12T10:00:00"), ist("2025-04-13T20:00:00"), "Asia/Kolkata", "INR", true]],
    Targets: [header("Targets"), [ist("2025-01-15T09:00:00"), 3200, 2800, 1800, 240000, "Attendee launch plan"]],
    Campaigns: [header("Campaigns"), campaign],
    "Daily Marketing": [header("Daily Marketing"), daily("AD-1", 100), daily("AD-1", 100), daily("AD-2", 0)],
    People: [header("People"), ["Leena Kapoor", "external", ist("2025-02-25T09:00:00"), "campaign", "Paid Social", "Arjun Verma", "E0001", "C02", "T04"]],
    "Interest and Engagement": [header("Interest and Engagement")],
    Registrations: [header("Registrations")],
    "Registration History": [header("Registration History")],
    "Check-ins": [header("Check-ins"), [null, null, null, null, null, null, null, null, null, null, null, null]],
    ...overrides,
  };
  return Object.entries(sheets).map(([sheet, data]) => ({ sheet, data }));
}

describe("parseAttendeeWorkbook", () => {
  it("returns every source table in import order, tagged with the dataset", () => {
    const tables = parseAttendeeWorkbook(workbook());
    expect(tables.map((t) => t.spec.table)).toEqual(SOURCE_TABLES.map((s) => s.table));
    const event = tables.find((t) => t.spec.table === "event")!.rows[0];
    expect(event).toMatchObject({
      dataset_id: "campusfest_2025",
      is_simulated: false,
      history_start: "2025-01-15",
      event_ends_at: "2025-04-13T20:00:00+05:30",
      fictional: true,
    });
  });

  it("keeps one row for exact import copies and counts them", () => {
    const daily = parseAttendeeWorkbook(workbook()).find((t) => t.spec.table === "daily_marketing")!;
    expect(daily.sourceRows).toBe(3);
    expect(daily.exactCopies).toBe(1);
    expect(daily.rows.map((r) => r.activity_id)).toEqual(["AD-1", "AD-2"]);
  });

  it("stops when an id repeats with different values", () => {
    const rows = workbook()[3].data;
    const changed = [...rows.slice(0, 2), [...rows[2]]];
    changed[2][8] = 999; // same activity_id, different spend
    expect(() => parseAttendeeWorkbook(workbook({ "Daily Marketing": changed }))).toThrow(/appears twice with different values/);
  });

  it("stops when a sheet's columns change", () => {
    const renamed = [["campaign", ...header("Campaigns").slice(1)]];
    expect(() => parseAttendeeWorkbook(workbook({ Campaigns: renamed }))).toThrow(/columns changed/);
  });

  it("derives owners from the owner_id/owner_name pairs", () => {
    const owners = parseAttendeeWorkbook(workbook()).find((t) => t.spec.table === "owners")!;
    expect(owners.rows).toEqual([
      { dataset_id: "campusfest_2025", is_simulated: false, owner_id: "T04", owner_name: "Arjun Verma" },
    ]);
  });

  it("stops when one owner_id has two names", () => {
    const person = ["Leena Kapoor", "external", ist("2025-02-25T09:00:00"), "campaign", "Paid Social", "Someone Else", "E0001", "C02", "T04"];
    expect(() => parseAttendeeWorkbook(workbook({ People: [header("People"), person] }))).toThrow(/owner_id T04 has two names/);
  });
});
