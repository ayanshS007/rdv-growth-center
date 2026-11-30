import path from "node:path";

import readXlsxFile from "read-excel-file/node";
import { beforeAll, describe, expect, it } from "vitest";

import { type WorkbookSheet, parseAttendeeWorkbook } from "@/lib/import/attendee-workbook";

import {
  type DatasetOutcomes,
  campaignOutcomesSql,
  computeCampaignOutcomes,
  outcomesFromSqlRows,
} from "./campaign-outcomes";

const WORKBOOK = path.resolve(import.meta.dirname, "../../../data/raw/Attendee Dataset.xlsx");

let campusfest: DatasetOutcomes;

beforeAll(async () => {
  const sheets = (await readXlsxFile(WORKBOOK)) as WorkbookSheet[];
  const tables = new Map(parseAttendeeWorkbook(sheets).map((t) => [t.spec.table, t.rows]));
  campusfest = computeCampaignOutcomes({
    campaigns: tables.get("campaigns")!,
    people: tables.get("people")!,
    registrations: tables.get("registrations")!,
    checkins: tables.get("checkins")!,
    dailyMarketing: tables.get("daily_marketing")!,
  });
}, 30_000);

describe("campaign outcomes on campusfest_2025 (known values)", () => {
  it("counts 2,050 verified external attendees, 125 of them unattributed walk-ins", () => {
    expect(campusfest.attendees).toBe(2_050);
    expect(campusfest.unattributedAttendees).toBe(125);
  });

  it("gives registrants, attendees and net spend per campaign", () => {
    expect(campusfest.campaigns.map((c) => [c.campaignId, c.registrants, c.attendees, c.spendInr])).toEqual([
      ["C01", 520, 390, 42_000],
      ["C02", 680, 340, 93_000],
      ["C03", 350, 175, 59_000], // 61,000 debits less a 2,000 vendor credit
      ["C04", 450, 385, 31_000],
      ["C05", 350, 275, 19_000], // 19,500 less a 500 credit
      ["C06", 250, 195, 14_000],
      ["C07", 200, 165, 16_000],
    ]);
  });

  it("derives show-up rate and cost per attendee", () => {
    const c02 = campusfest.campaigns.find((c) => c.campaignId === "C02")!;
    expect(c02.attendeesPerRegistrant).toBe(0.5);
    expect(c02.costPerAttendee).toEqual({ status: "ok", value: 93_000 / 340 });
    const c04 = campusfest.campaigns.find((c) => c.campaignId === "C04")!;
    expect(c04.attendeesPerRegistrant).toBeCloseTo(0.8556, 4);
    expect(c04.costPerAttendee.value).toBeCloseTo(80.52, 2);
  });
});

describe("cost per attendee edge cases", () => {
  const tables = {
    campaigns: [{ campaign_id: "A" }, { campaign_id: "B" }, { campaign_id: "C" }],
    people: [
      { person_id: "p1", person_type: "external" },
      { person_id: "p2", person_type: "external" },
      { person_id: "p3", person_type: "internal" },
      { person_id: "w1", person_type: "external" },
    ],
    registrations: [
      { registration_id: "r1", person_id: "p1", campaign_id: "A", registered_at: "2026-08-01T10:00:00+05:30" },
      { registration_id: "r2", person_id: "p2", campaign_id: "B", registered_at: "2026-08-02T10:00:00+05:30" },
      // A later second registration does not move p2 to campaign A.
      { registration_id: "r3", person_id: "p2", campaign_id: "A", registered_at: "2026-08-05T10:00:00+05:30" },
      { registration_id: "r4", person_id: "p3", campaign_id: "A", registered_at: "2026-08-01T10:00:00+05:30" },
    ],
    checkins: [
      { person_id: "p1", result: "admitted", verification: "verified" },
      { person_id: "p1", result: "admitted", verification: "verified" }, // second day: counted once
      { person_id: "p2", result: "pending", verification: "unverified" }, // not an attendee
      { person_id: "p3", result: "admitted", verification: "verified" }, // internal: not an attendee
      { person_id: "w1", result: "admitted", verification: "verified" }, // walk-in: unattributed
    ],
    dailyMarketing: [
      { campaign_id: "A", marketing_spend_inr: 0 },
      { campaign_id: "B", marketing_spend_inr: 500 },
      { campaign_id: "C", marketing_spend_inr: 100 },
    ],
  };

  it('is "not modelled" (never 0) when spend is not modelled', () => {
    const out = computeCampaignOutcomes(tables, { spendNotModelled: ["A"] });
    const a = out.campaigns.find((c) => c.campaignId === "A")!;
    expect(a).toMatchObject({ registrants: 1, attendees: 1, spendInr: 0, attendeesPerRegistrant: 1 });
    expect(a.costPerAttendee).toEqual({ status: "not_modelled", value: null });
  });

  it('is "no attendees" when nobody attended, and counts people once', () => {
    const out = computeCampaignOutcomes(tables);
    expect(out.attendees).toBe(2);
    expect(out.unattributedAttendees).toBe(1);
    expect(out.campaigns.find((c) => c.campaignId === "B")).toMatchObject({
      registrants: 1,
      attendees: 0,
      attendeesPerRegistrant: 0,
      costPerAttendee: { status: "no_attendees", value: null },
    });
    expect(out.campaigns.find((c) => c.campaignId === "C")).toMatchObject({ registrants: 0, attendeesPerRegistrant: null });
  });

  it("gives the same outcomes from SQL count rows", () => {
    const fromSql = outcomesFromSqlRows(
      [
        { campaign_id: "A", registrants: "1", attendees: "1", spend_inr: "0", total_attendees: 2, unattributed_attendees: 1 },
        { campaign_id: "B", registrants: 1, attendees: 0, spend_inr: 500, total_attendees: 2, unattributed_attendees: 1 },
        { campaign_id: "C", registrants: 0, attendees: 0, spend_inr: 100, total_attendees: 2, unattributed_attendees: 1 },
      ],
      { spendNotModelled: ["A"] },
    );
    expect(fromSql).toEqual(computeCampaignOutcomes(tables, { spendNotModelled: ["A"] }));
  });

  it("builds SQL for the given dataset only", () => {
    const sql = campaignOutcomesSql("rdv_2026_plan");
    expect(sql).toContain("dataset_id = 'rdv_2026_plan'");
    expect(sql).not.toContain("campusfest_2025");
    expect(sql).toMatch(/result = 'admitted' and c\.verification = 'verified'/);
  });
});
