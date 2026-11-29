import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { RDV_2026_PLAN as plan } from "@config/rdv_2026_plan";

const CONFIG_FILE = path.resolve(import.meta.dirname, "../../../../config/rdv_2026_plan.ts");
const bets = plan.campaigns.filter((c) => c.kind === "bet");
const alwaysOn = plan.campaigns.filter((c) => c.kind === "always_on");
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const byId = (id: string) => plan.campaigns.find((c) => c.id === id)!;

describe("config/rdv_2026_plan.ts", () => {
  it("tags every number with where it comes from", () => {
    // A line that sets a constant or a property to a number (or a list of
    // numbers) must say "deck slide 1", "deck slide 2", "deck model" or "assumption".
    const numberValue = /(?:^\s*const [A-Z_]+ = -?\d|(?:^|[\s{,(])"?[A-Za-z]+"?: (?:-?\d|\[\s*-?\d))/;
    const untagged = readFileSync(CONFIG_FILE, "utf8")
      .split("\n")
      .map((line, i) => ({ line, n: i + 1 }))
      .filter(({ line }) => numberValue.test(line.split("//")[0]) && !/\/\/ (deck slide [12]|deck model|assumption)/.test(line));
    expect(untagged).toEqual([]);
  });

  it("has the deck's headline numbers", () => {
    expect(plan.referenceLines).toEqual({ base: 22_850, stretch: 31_440, stretchAdd: 8_590, ceiling: 38_110 });
    expect(plan.referenceLines.stretch - plan.referenceLines.base).toBe(plan.referenceLines.stretchAdd);
    expect(plan.funnel).toEqual({ impressions: 852_000, registerRate: 0.014, signUps: 11_930, showUpRate: 0.72, checkIns: 8_590 });
  });

  it("derives the targets as specified", () => {
    expect(plan.targets).toMatchObject({
      effectiveAt: "2026-08-01T09:00:00+05:30",
      uniqueExternalVisitorsGoal: 31_440,
      marketingBudgetInr: 188_453,
      registrationGoal: Math.round(31_440 / 0.72), // 43,667
      identifiedExternalPeopleGoal: Math.round((Math.round(31_440 / 0.72) * 3_600) / 3_200), // 49,125
    });
    expect(plan.targets.registrationGoal).toBe(43_667);
    expect(plan.targets.identifiedExternalPeopleGoal).toBe(49_125);
  });

  it("sets the event window", () => {
    expect(plan.event).toMatchObject({
      name: "Rendezvous 2026",
      startDate: "2026-09-28",
      endDate: "2026-10-01",
      timezone: "Asia/Kolkata",
      currency: "INR",
      historyStart: "2026-08-01",
      historyEnd: "2026-10-05",
      fictional: true,
    });
  });

  it("has five bets whose adds, budgets and funnel add up to the deck totals", () => {
    expect(bets.map((b) => [b.id, b.name, b.plannedAttendees])).toEqual([
      ["RDV-B1", "Quiz Circuit", 1_720],
      ["RDV-B2", "Squad Pass", 1_750],
      ["RDV-B3", "Evening Pass", 3_430],
      ["RDV-B4", "Battle Pool", 1_010],
      ["RDV-B5", "Creator Links", 680],
    ]);
    expect(sum(bets.map((b) => b.plannedAttendees))).toBe(plan.referenceLines.stretchAdd);
    expect(sum(bets.map((b) => b.plannedBudgetInr))).toBe(plan.targets.marketingBudgetInr);
    expect(sum(bets.map((b) => b.plannedSignUps))).toBe(plan.funnel.signUps);
    expect(sum(bets.map((b) => b.plannedImpressions))).toBe(plan.funnel.impressions);
    // The cost model's exact bet costs, which slide 2 shows rounded to Rs 0.1k.
    expect(bets.map((b) => b.plannedBudgetInr)).toEqual([29_684, 34_977, 49_354, 28_662, 45_776]);
    expect(plan.targets.marketingBudgetInr).toBe(188_453);
    expect(bets.map((b) => Math.round(b.plannedBudgetInr / 100) / 10)).toEqual([29.7, 35.0, 49.4, 28.7, 45.8]);
    // Planned cost per head for Creator Links is about Rs 67.
    expect(byId("RDV-B5").plannedBudgetInr / byId("RDV-B5").plannedAttendees).toBeCloseTo(67.3, 1);
  });

  it("puts the launch windows in weeks before 28 Sep (T-n = 28 Sep minus 7n days)", () => {
    const window = (id: string) => [byId(id).plannedStartAt, byId(id).plannedEndAt];
    const festEnd = plan.event.endsAt;
    expect(window("RDV-B2")).toEqual(["2026-08-03T09:00:00+05:30", "2026-08-31T23:59:59+05:30"]); // T-8 to T-4
    expect(window("RDV-B1")).toEqual(["2026-08-17T09:00:00+05:30", "2026-09-07T23:59:59+05:30"]); // T-6 to T-3
    expect(window("RDV-B5")).toEqual(["2026-08-24T09:00:00+05:30", festEnd]); // T-5 to fest
    expect(window("RDV-B4")).toEqual(["2026-08-31T09:00:00+05:30", festEnd]); // T-4 to fest
    expect(window("RDV-B3")).toEqual(["2026-09-07T09:00:00+05:30", festEnd]); // T-3 to fest
    expect(plan.milestones).toEqual([
      expect.objectContaining({ name: "One pass + Gate 1 check-in", startDate: "2026-08-03", endDate: "2026-08-17" }),
    ]);
    expect(plan.campaigns.some((c) => c.name.includes("Gate 1"))).toBe(false);
  });

  it("models the always-on channels as the base, with spend not modelled", () => {
    expect(alwaysOn.map((a) => [a.id, a.name])).toEqual([
      ["RDV-AO1", "Organic social"],
      ["RDV-AO2", "Campus ambassadors"],
      ["RDV-AO3", "Unstop listings"],
    ]);
    expect(sum(alwaysOn.map((a) => a.plannedAttendees)) + plan.walkIns.plannedAttendees).toBe(plan.referenceLines.base);
    for (const a of alwaysOn) expect([a.plannedBudgetInr, a.spendModelled]).toEqual([0, false]);
    for (const b of bets) expect(b.spendModelled).toBe(true);
  });

  it("has four role-based owners and every campaign has one", () => {
    expect(plan.owners.map((o) => o.name)).toEqual(["Publicity lead", "Competitions lead", "Outreach lead", "Creator lead"]);
    const ownerIds = new Set(plan.owners.map((o) => o.id));
    for (const c of plan.campaigns) expect(ownerIds.has(c.ownerId)).toBe(true);
    expect(ownerIds.has(plan.walkIns.ownerId)).toBe(true);
  });

  it("lists the demo stories", () => {
    expect(plan.demoStories.map((s) => s.id)).toEqual([
      "evening_pass_show_up_gap",
      "creator_links_cost_outlier",
      "quiz_circuit_beats_target",
      "squad_pass_and_battle_pool_on_plan",
      "total_below_ceiling",
    ]);
  });
});
