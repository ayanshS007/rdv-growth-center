import { beforeAll, describe, expect, it } from "vitest";

import type { DbRow } from "@/lib/import/attendee-workbook";
import { ENUM_COLUMNS, type Vocabulary } from "@/lib/seed/vocabulary";
import { loadCampusfestWorkbook } from "@/test/campusfest-workbook";
import { RDV_2026_PLAN as plan } from "@config/rdv_2026_plan";

import { type GeneratedDataset, generateRdvPlan } from "./generate";
import { contentHash } from "./hash";
import { MAX_REQUEST_BYTES, MAX_ROWS_PER_STATEMENT, buildStageChunks, generatedOutcomes, packRequests } from "./pipeline";
import { checkDemoStories } from "./report";
import { validateDataset } from "./validate";

let vocabulary: Vocabulary;
let dataset: GeneratedDataset;
const rows = (table: string): DbRow[] => dataset.tables.find((t) => t.table === table)!.rows;

beforeAll(async () => {
  ({ vocabulary } = await loadCampusfestWorkbook());
  dataset = generateRdvPlan(plan, vocabulary);
}, 60_000);

describe("generateRdvPlan", () => {
  it("passes validation: unique keys, resolvable references, history window", () => {
    expect(validateDataset(dataset, plan, vocabulary)).toEqual([]);
  });

  it("uses only enum values that campusfest_2025 uses", () => {
    for (const { key, table, column } of ENUM_COLUMNS) {
      const used = new Set(rows(table).map((r) => r[column]));
      for (const value of used) expect(vocabulary.enums[key]).toContain(value);
    }
  });

  it("marks every row as simulated rdv_2026_plan data", () => {
    for (const { rows: tableRows } of dataset.tables) {
      for (const r of tableRows) expect([r.dataset_id, r.is_simulated]).toEqual(["rdv_2026_plan", true]);
    }
    for (const t of dataset.thresholds) expect([t.dataset_id, t.is_simulated]).toEqual(["rdv_2026_plan", true]);
  });

  it("writes the event, targets, owners and campaigns from the plan", () => {
    expect(rows("event")[0]).toMatchObject({
      event_name: "Rendezvous 2026",
      event_starts_at: "2026-09-28T10:00:00+05:30",
      event_ends_at: "2026-10-01T22:00:00+05:30",
      history_start: "2026-08-01",
      history_end: "2026-10-05",
      fictional: true,
    });
    expect(rows("targets")).toHaveLength(1);
    expect(rows("targets")[0]).toMatchObject({
      effective_at: "2026-08-01T09:00:00+05:30",
      unique_external_visitors_goal: 31_440,
      registration_goal: 43_667,
      identified_external_people_goal: 49_125,
      marketing_budget_inr: 188_453,
    });
    expect(rows("owners").map((o) => o.owner_name)).toEqual(["Competitions lead", "Creator lead", "Outreach lead", "Publicity lead"]);
    expect(rows("campaigns").map((c) => c.campaign_id)).toEqual([
      "RDV-AO1", "RDV-AO2", "RDV-AO3", "RDV-B1", "RDV-B2", "RDV-B3", "RDV-B4", "RDV-B5",
    ]);
  });

  it("records always-on spend as 0 and treats its cost per attendee as not modelled", () => {
    const ao = new Set(plan.campaigns.filter((c) => !c.spendModelled).map((c) => c.id));
    const aoDaily = rows("daily_marketing").filter((d) => ao.has(String(d.campaign_id)));
    expect(aoDaily.length).toBeGreaterThan(0);
    expect(aoDaily.every((d) => d.marketing_spend_inr === 0)).toBe(true);
    const outcomes = generatedOutcomes(dataset, plan);
    for (const id of ao) {
      expect(outcomes.campaigns.find((c) => c.campaignId === id)!.costPerAttendee).toEqual({ status: "not_modelled", value: null });
    }
  });

  it("spends each bet's simulated budget, net of credits, only inside its window", () => {
    const outcomes = generatedOutcomes(dataset, plan);
    for (const bet of plan.campaigns.filter((c) => c.kind === "bet")) {
      const credits = plan.simulation.ledgerAdjustments.filter((a) => a.campaignId === bet.id).reduce((n, a) => n + a.amountInr, 0);
      expect(outcomes.campaigns.find((c) => c.campaignId === bet.id)!.spendInr).toBe(
        Math.round(bet.plannedBudgetInr * bet.simulation.spendFactor) + credits,
      );
      const days = rows("daily_marketing").filter((d) => d.campaign_id === bet.id && Number(d.impressions) > 0);
      for (const d of days) {
        expect(String(d.activity_date) >= bet.plannedStartAt.slice(0, 10)).toBe(true);
        expect(String(d.activity_date) <= bet.plannedEndAt.slice(0, 10)).toBe(true);
      }
    }
  });

  it("keeps daily funnels consistent: impressions >= clicks, starts >= sign-ups", () => {
    const signUps = new Map<string, number>();
    for (const r of rows("registrations")) {
      const key = `${r.campaign_id}|${String(r.registered_at).slice(0, 10)}`;
      signUps.set(key, (signUps.get(key) ?? 0) + 1);
    }
    for (const d of rows("daily_marketing")) {
      expect(Number(d.impressions)).toBeGreaterThanOrEqual(Number(d.clicks));
      expect(Number(d.impressions)).toBeGreaterThanOrEqual(Number(d.reported_reach));
      expect(Number(d.registration_starts)).toBeGreaterThanOrEqual(signUps.get(`${d.campaign_id}|${d.activity_date}`) ?? 0);
    }
  });

  it("has every attendee confirmed before entry, and no entry before registration", () => {
    const history = new Map<string, { at: number; status: string }[]>();
    for (const h of rows("registration_history")) {
      const list = history.get(String(h.registration_id)) ?? [];
      list.push({ at: Date.parse(String(h.effective_at)), status: String(h.status) });
      history.set(String(h.registration_id), list);
    }
    const registeredAt = new Map(rows("registrations").map((r) => [r.registration_id, Date.parse(String(r.registered_at))]));
    for (const [id, list] of history) {
      list.sort((a, b) => a.at - b.at);
      expect(list[0]).toEqual({ at: registeredAt.get(id), status: "interested" });
    }
    const firstAdmission = new Map<string, number>();
    for (const c of rows("checkins")) {
      if (c.registration_id === null) continue;
      const at = Date.parse(String(c.occurred_at));
      expect(at).toBeGreaterThan(registeredAt.get(c.registration_id)!);
      if (c.result === "admitted" && !(firstAdmission.get(String(c.registration_id))! <= at)) {
        firstAdmission.set(String(c.registration_id), at);
      }
    }
    for (const [id, at] of firstAdmission) {
      const before = history.get(id)!.filter((h) => h.at < at);
      expect(before.at(-1)!.status).toBe("confirmed");
    }
  });

  it("builds in every demo story", () => {
    const stories = checkDemoStories(plan, generatedOutcomes(dataset, plan));
    expect(stories.filter((s) => !s.pass)).toEqual([]);
    expect(stories).toHaveLength(plan.demoStories.length);
  });

  it("seeds a cost and a show-up threshold per bet, from the plan", () => {
    expect(dataset.thresholds).toHaveLength(10);
    const b1 = dataset.thresholds.filter((t) => t.campaign_id === "RDV-B1");
    expect(b1).toEqual([
      expect.objectContaining({ metric: "cost_per_attendee", direction: "lower_is_better", scale_at: 17.26, change_at: 25.89, stop_at: 34.52 }),
      expect.objectContaining({ metric: "show_up_rate", direction: "higher_is_better", scale_at: 0.72, change_at: 0.6, stop_at: 0.5 }),
    ]);
    for (const t of dataset.thresholds) expect(String(t.rationale)).toMatch(/^Assumption:/);
  });

  it("writes one campaign plan per campaign; always-on spend is not modelled (null, never 0)", () => {
    expect(dataset.campaignPlans.map((p) => p.campaign_id).sort()).toEqual(plan.campaigns.map((c) => c.id).sort());
    for (const p of dataset.campaignPlans) {
      const c = plan.campaigns.find((x) => x.id === p.campaign_id)!;
      expect(p).toMatchObject({ kind: c.kind, planned_attendees: c.plannedAttendees, spend_modelled: c.spendModelled });
      expect(p.planned_spend_inr).toBe(c.spendModelled ? c.plannedBudgetInr : null);
      expect(String(p.basis)).toMatch(/Assumption/);
    }
  });

  it("stages at most 1,000 rows per INSERT, in requests under the size limit", () => {
    const chunks = buildStageChunks(dataset, "test-run");
    expect(Math.max(...chunks.map((c) => c.rowCount))).toBeLessThanOrEqual(MAX_ROWS_PER_STATEMENT);
    expect(chunks.reduce((n, c) => n + c.rowCount, 0)).toBe(
      dataset.tables.reduce((n, t) => n + t.rows.length, 0) + dataset.thresholds.length + dataset.campaignPlans.length,
    );
    for (const request of packRequests(chunks)) {
      expect(request.reduce((n, c) => n + Buffer.byteLength(c.sql) + 1, 0)).toBeLessThanOrEqual(MAX_REQUEST_BYTES);
    }
  });

  it("is deterministic: the same plan gives the same content hash, another seed a different one", () => {
    expect(contentHash(generateRdvPlan(plan, vocabulary))).toBe(contentHash(dataset));
    const reseeded = { ...plan, simulation: { ...plan.simulation, randomSeed: plan.simulation.randomSeed + 1 } };
    expect(contentHash(generateRdvPlan(reseeded, vocabulary))).not.toBe(contentHash(dataset));
  }, 60_000);

  it("refuses a value campusfest_2025 does not use", () => {
    const bad = { ...vocabulary, enums: { ...vocabulary.enums, channel: vocabulary.enums.channel.filter((c) => c !== "creators") } };
    expect(() => generateRdvPlan(plan, bad)).toThrow(/"creators" is not a channel value in campusfest_2025/);
  });
});
