/**
 * The demo stories of the simulated rdv_2026_plan, read back through the
 * metrics layer (live database). The story bounds come from
 * config/rdv_2026_plan.ts.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { HAS_SUPABASE_API } from "@/test/live-database";
import { RDV_2026_PLAN as plan } from "@config/rdv_2026_plan";

import type { CampaignMetrics } from "./engine";
import { getMetrics } from "./server";

const DS = plan.datasetId;
const LIVE_TIMEOUT = 60_000;

const story = <K extends (typeof plan.demoStories)[number]["kind"]>(kind: K) =>
  plan.demoStories.find((s) => s.kind === kind) as Extract<(typeof plan.demoStories)[number], { kind: K }>;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

describe.skipIf(!HAS_SUPABASE_API)("demo stories of rdv_2026_plan through the metrics (live database)", () => {
  const metrics = getMetrics();
  let campaigns: CampaignMetrics[];
  const bets = () => campaigns.filter((c) => c.kind === "bet");
  const campaign = (id: string) => campaigns.find((c) => c.campaign_id === id)!;

  beforeAll(async () => {
    const r = await metrics.campaigns({ datasetId: DS });
    expect(r.is_simulated).toBe(true);
    campaigns = r.values.campaigns;
  }, LIVE_TIMEOUT);

  it("B3 Evening Pass: about 55% of sign-ups attend, and its show-up rate is the lowest of the bets, below 72%", () => {
    const s = story("show_up_gap");
    const b3 = campaign(s.campaignId);
    // The story as the deck defines show-up (attendees per sign-up).
    expect(b3.attended_per_registration).toBeGreaterThanOrEqual(s.showUpRange[0]);
    expect(b3.attended_per_registration).toBeLessThanOrEqual(s.showUpRange[1]);
    // The metric's show-up rate (attended / confirmed): lowest of the bets and below the target.
    expect(b3.show_up_rate).toBeLessThan(s.targetShowUpRate);
    expect(Math.min(...bets().map((c) => c.show_up_rate!))).toBe(b3.show_up_rate);
  });

  it("B5 Creator Links: cost per attendee at least 3x the median of the other bets", () => {
    const s = story("cost_outlier");
    const b5 = campaign(s.campaignId);
    const others = bets().filter((c) => c.campaign_id !== s.campaignId).map((c) => c.cost_per_attendee.value!);
    expect(b5.cost_per_attendee.status).toBe("ok");
    expect(b5.cost_per_attendee.value! / median(others)).toBeGreaterThanOrEqual(s.minMultipleOfPeerMedian);
  });

  it("B1 Quiz Circuit: above its attendee target (its own plan, stored in campaign_plans)", () => {
    const s = story("beats_target");
    const b1 = campaign(s.campaignId);
    expect(b1.plan!.planned_attendees).toBe(plan.campaigns.find((c) => c.id === s.campaignId)!.plannedAttendees);
    expect(b1.plan!.attended_vs_plan).toBeGreaterThan(1);
    expect(b1.plan!.attended_vs_plan! - 1).toBeGreaterThanOrEqual(s.overPlanRange[0]);
    expect(b1.plan!.attended_vs_plan! - 1).toBeLessThanOrEqual(s.overPlanRange[1]);
  });

  it("always-on spend is not modelled: cost per attendee is null with reason 'not modelled', never 0", async () => {
    const alwaysOn = campaigns.filter((c) => c.kind === "always_on");
    expect(alwaysOn.map((c) => c.campaign_id)).toEqual(["RDV-AO1", "RDV-AO2", "RDV-AO3"]);
    for (const c of alwaysOn) {
      expect(c.spend_modelled).toBe(false);
      expect(c.cost_per_attendee).toEqual({ value: null, status: "not_modelled", reason: "not modelled" });
      expect(c.cost_per_registration).toEqual({ value: null, status: "not_modelled", reason: "not modelled" });
    }
    const f = await metrics.funnel({ datasetId: DS });
    expect(f.values.cost_per_attendee).toBeNull();
    expect(f.values.cost_per_attendee_status).toBe("not_modelled");
    expect(f.values.unmodelled_spend_campaigns).toEqual(["RDV-AO1", "RDV-AO2", "RDV-AO3"]);
    expect(f.values.modelled_cost_per_attendee).toBeGreaterThan(0);
  }, LIVE_TIMEOUT);

  it("flags B3's show-up as the dataset's worst per-person stage", async () => {
    const b = await metrics.bottleneck({ datasetId: DS });
    expect(b.values.per_person_bottleneck).toMatchObject({ campaign_id: "RDV-B3", stage: "attended" });
  }, LIVE_TIMEOUT);

  it("evaluates every bet's thresholds in their own direction; B1 is a scale, B3's 66% show-up is a change", async () => {
    const t = await metrics.thresholdStatus({ datasetId: DS });
    expect(t.values.rules).toHaveLength(10);
    for (const r of t.values.rules) {
      expect(r.is_assumption).toBe(true);
      expect(r.status).not.toBeNull();
      const better = (a: number, b: number) => (r.direction === "higher_is_better" ? a >= b : a <= b);
      if (r.status === "scale") expect(better(r.value!, r.scale_at!)).toBe(true);
      if (r.status === "stop") expect(better(r.stop_at!, r.value!)).toBe(true);
    }
    expect(t.values.campaigns.find((c) => c.campaign_id === "RDV-B1")!.status).toBe("scale");
    expect(t.values.rules.find((r) => r.campaign_id === "RDV-B3" && r.metric === "show_up_rate")!.status).toBe("change");
    expect(t.values.campaigns.find((c) => c.campaign_id === "RDV-B3")!.status).toBe("change");
    const b5Cost = t.values.rules.find((r) => r.campaign_id === "RDV-B5" && r.metric === "cost_per_attendee")!;
    expect(b5Cost.direction).toBe("lower_is_better");
    expect(b5Cost.value).toBe(campaign("RDV-B5").cost_per_attendee.value);
  }, LIVE_TIMEOUT);

  it("says watch, with the reason, before a campaign starts or under 30 confirmed", async () => {
    const t = await metrics.thresholdStatus({ datasetId: DS, to: "2026-08-20" });
    const b3 = t.values.rules.filter((r) => r.campaign_id === "RDV-B3");
    for (const r of b3) {
      expect(r.status).toBe("watch");
      expect(r.reason).toMatch(/has not started|fewer than 30 confirmed/);
    }
  }, LIVE_TIMEOUT);

  it("projects to the fest as of a date before it, using only data up to that date", async () => {
    const p = await metrics.projection({ datasetId: DS, to: "2026-09-15", showUpRate: 0.72 });
    expect(p.values.status).toBe("projection");
    if (p.values.status !== "projection") return;
    expect([p.values.horizon, p.values.days_remaining]).toEqual(["2026-10-01", 16]);
    const visitors = p.values.metrics.find((m) => m.metric === "unique_external_visitors")!;
    expect(visitors.run_rate!.projected).toBeGreaterThan(0);
    expect(visitors.assumption).toMatch(/assumed show-up rate of 0.72/);
  }, LIVE_TIMEOUT);
});
