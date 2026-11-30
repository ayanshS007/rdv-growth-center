/**
 * The metrics layer against the live campusfest_2025 data. The expected
 * numbers were computed independently from the RISA workbook.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { HAS_SUPABASE_API } from "@/test/live-database";

import type {
  CampaignMetrics,
  FunnelStageName,
  FunnelValues,
  MetricResult,
  TargetsValues,
} from "./engine";
import { getMetrics } from "./server";

const CF = "campusfest_2025";
const LIVE_TIMEOUT = 60_000;

const stage = (f: MetricResult<"funnel", FunnelValues>, name: FunnelStageName) =>
  f.values.stages.find((s) => s.stage === name)!;
const goals = (t: MetricResult<"targets", TargetsValues>) =>
  Object.fromEntries(t.values.summary!.map((r) => [r.metric, r.target]));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

describe.skipIf(!HAS_SUPABASE_API)("metrics on campusfest_2025 (live database, known values)", () => {
  const metrics = getMetrics();
  let funnel: MetricResult<"funnel", FunnelValues>;
  let campaigns: CampaignMetrics[];
  const campaign = (id: string) => campaigns.find((c) => c.campaign_id === id)!;

  beforeAll(async () => {
    const [f, c] = await Promise.all([metrics.funnel({ datasetId: CF }), metrics.campaigns({ datasetId: CF })]);
    funnel = f;
    campaigns = c.values.campaigns;
  }, LIVE_TIMEOUT);

  describe("envelope", () => {
    it("says what it computed, over which range, and how", () => {
      expect(funnel).toMatchObject({ metric: "funnel", dataset_id: CF, is_simulated: false, from: "2025-01-15", to: "2025-04-20" });
      expect(funnel.method).toMatch(/first registration/);
      expect(funnel.inputs).toMatchObject({ identified: 3_500, registered: 2_800, spend_inr: 274_000, time_zone: "Asia/Kolkata" });
    });
  });

  describe("3. targets vs actuals (versioned by effective_at)", () => {
    it("applies the revised plan from 15 Mar 2025: 3,600 / 3,200 / 2,200 / Rs 3,00,000", async () => {
      const t = await metrics.targets({ datasetId: CF, from: "2025-03-15", to: "2025-03-15" });
      expect(t.values.target_version).toBe("Attendee revised plan");
      expect(goals(t)).toEqual({ identified: 3_600, registered: 3_200, unique_external_visitors: 2_200, spend_inr: 300_000 });
    }, LIVE_TIMEOUT);

    it("applies the launch plan before 15 Mar: 3,200 / 2,800 / 1,800 / Rs 2,40,000", async () => {
      const t = await metrics.targets({ datasetId: CF, from: "2025-03-14", to: "2025-03-14" });
      expect(t.values.target_version).toBe("Attendee launch plan");
      expect(goals(t)).toEqual({ identified: 3_200, registered: 2_800, unique_external_visitors: 1_800, spend_inr: 240_000 });
    }, LIVE_TIMEOUT);

    it("switches version day by day in the daily series, and ends on the actuals", async () => {
      const t = await metrics.targets({ datasetId: CF, from: "2025-03-13", to: "2025-04-20" });
      const byDate = new Map(t.values.daily.map((d) => [d.date, d]));
      expect(byDate.get("2025-03-14")).toMatchObject({ target_version: "Attendee launch plan", registration_goal: 2_800, budget_inr: 240_000 });
      expect(byDate.get("2025-03-15")).toMatchObject({ target_version: "Attendee revised plan", registration_goal: 3_200, budget_inr: 300_000 });
      expect(t.values.daily[0].date).toBe("2025-03-13");
      expect(t.values.summary!.map((r) => [r.metric, r.actual])).toEqual([
        ["identified", 3_500],
        ["registered", 2_800],
        ["unique_external_visitors", 2_050],
        ["spend_inr", 274_000],
      ]);
      const reg = t.values.summary!.find((r) => r.metric === "registered")!;
      expect(reg.attainment).toBeCloseTo(2_800 / 3_200, 6);
      expect(reg.gap).toBe(400);
    }, LIVE_TIMEOUT);

    it("paces spend against a linear plan to date (an assumption)", async () => {
      const t = await metrics.targets({ datasetId: CF, to: "2025-03-14" });
      const p = t.values.budget_pacing;
      // Linear over the campaigns' planned run, 20 Jan to 13 Apr 2025 (84 days); 14 Mar is day 54.
      expect([p.plan_start, p.plan_end]).toEqual(["2025-01-20", "2025-04-13"]);
      expect(p.plan_to_date_inr).toBeCloseTo((240_000 * 54) / 84, 2);
      expect(p.spend_vs_plan).toBeCloseTo(p.spend_to_date_inr / p.plan_to_date_inr!, 5);
      expect(p.remaining_budget_inr).toBe(240_000 - p.spend_to_date_inr);
      expect(p.assumption).toMatch(/evenly/);
    }, LIVE_TIMEOUT);
  });

  describe("1. funnel", () => {
    it("gives the campaign-attributed funnel: identified 3,500, registered 2,800, confirmed 2,500, attended 1,925", () => {
      expect(["identified", "registered", "confirmed", "attended"].map((s) => stage(funnel, s as FunnelStageName).count)).toEqual([
        3_500, 2_800, 2_500, 1_925,
      ]);
    });

    it("counts 125 walk-ins as visitors (never attributed): 2,050 unique external visitors", () => {
      expect(funnel.values.visitors).toMatchObject({ unique_external_visitors: 2_050, attributed_visitors: 1_925, walk_ins: 125 });
    });

    it("sums total spend: Rs 2,74,000", () => {
      expect(funnel.values.spend_inr).toBe(274_000);
      expect(funnel.values.cost_per_attendee_status).toBe("ok");
    });

    it("gives stage-to-stage conversion and drop-off, and labels rates that cross from anonymous counts", () => {
      const stages = funnel.values.stages;
      expect(stages.map((s) => s.stage)).toEqual([
        "impressions", "clicks", "sessions", "starts", "identified", "registered", "confirmed", "attended",
      ]);
      for (let i = 1; i < stages.length; i++) {
        expect(stages[i].conversion_from_previous).toBeCloseTo(stages[i].count / stages[i - 1].count, 6);
        expect(stages[i].drop_off_count).toBe(stages[i - 1].count - stages[i].count);
        expect(stages[i].drop_off_rate).toBeCloseTo(1 - stages[i].count / stages[i - 1].count, 6);
      }
      expect(stage(funnel, "clicks").rate_kind).toBe("anonymous");
      expect(stage(funnel, "identified")).toMatchObject({ rate_kind: "not_per_person" });
      expect(stage(funnel, "identified").rate_label).toMatch(/not a per-person rate/);
      expect(stage(funnel, "registered").rate_kind).toBe("per_person");
      expect(stage(funnel, "attended").conversion_from_previous).toBeCloseTo(1_925 / 2_500, 6);
    });

    it("gives unique visitors per day: day 1 = 1,430, day 2 = 1,345", async () => {
      expect(funnel.values.visitors.by_day.map((d) => [d.date, d.unique_external_visitors])).toEqual([
        ["2025-04-12", 1_430],
        ["2025-04-13", 1_345],
      ]);
      const [day1, day2] = await Promise.all([
        metrics.funnel({ datasetId: CF, from: "2025-04-12", to: "2025-04-12" }),
        metrics.funnel({ datasetId: CF, from: "2025-04-13", to: "2025-04-13" }),
      ]);
      expect(day1.values.visitors.unique_external_visitors).toBe(1_430);
      expect(day2.values.visitors.unique_external_visitors).toBe(1_345);
    }, LIVE_TIMEOUT);

    it("filters to one campaign without walk-ins", async () => {
      const f = await metrics.funnel({ datasetId: CF, campaignId: "C02" });
      expect(stage(f, "confirmed").count).toBe(580);
      expect(f.values.visitors).toMatchObject({ unique_external_visitors: null, walk_ins: null, attributed_visitors: 340 });
    }, LIVE_TIMEOUT);
  });

  describe("2. per campaign", () => {
    it("C02 Paid Social: spend 93,000, confirmed 580, attended 340, show-up 58.6%, Rs 274 per attendee", () => {
      const c = campaign("C02");
      expect([c.spend_inr, c.confirmed, c.attended]).toEqual([93_000, 580, 340]);
      expect(Math.round(c.show_up_rate! * 1000) / 10).toBe(58.6);
      expect(c.cost_per_attendee).toEqual({ value: 273.53, status: "ok", reason: null });
      expect(Math.round(c.cost_per_attendee.value!)).toBe(274);
    });

    it("C04 College Partnerships: 385 attended, show-up 91.7%, Rs 81 per attendee", () => {
      const c = campaign("C04");
      expect(c.attended).toBe(385);
      expect(Math.round(c.show_up_rate! * 1000) / 10).toBe(91.7);
      expect(Math.round(c.cost_per_attendee.value!)).toBe(81);
    });

    it("gives CTR, cost per registration and the per-person rates from the same counts", () => {
      const c = campaign("C02");
      expect(c.ctr).toBeCloseTo(c.clicks / c.impressions, 6);
      expect(c.cost_per_registration.value).toBeCloseTo(93_000 / 680, 2);
      expect(c.attended_per_registration).toBeCloseTo(340 / 680, 6);
      expect(c.registration_rate).toBeCloseTo(c.registered / c.identified, 6);
      expect(c.plan).toBeNull(); // campusfest_2025 has no per-campaign plans
    });

    it("adds up to the funnel", () => {
      const sum = (k: "identified" | "registered" | "confirmed" | "attended" | "spend_inr" | "impressions") =>
        campaigns.reduce((n, c) => n + c[k], 0);
      expect(sum("identified")).toBe(stage(funnel, "identified").count);
      expect(sum("registered")).toBe(stage(funnel, "registered").count);
      expect(sum("confirmed")).toBe(stage(funnel, "confirmed").count);
      expect(sum("attended")).toBe(stage(funnel, "attended").count);
      expect(sum("impressions")).toBe(stage(funnel, "impressions").count);
      expect(sum("spend_inr")).toBe(274_000);
    });
  });

  describe("4. projection", () => {
    it("projects from the last 14 days before the end of the range (run-rate and trend)", async () => {
      const [p, t] = await Promise.all([
        metrics.projection({ datasetId: CF, to: "2025-03-31" }),
        metrics.targets({ datasetId: CF, to: "2025-03-31" }),
      ]);
      expect(p.values.status).toBe("projection");
      if (p.values.status !== "projection") return;
      expect([p.values.as_of, p.values.horizon, p.values.days_remaining]).toEqual(["2025-03-31", "2025-04-13", 13]);
      const reg = p.values.metrics.find((m) => m.metric === "registered")!;
      // Only data up to the end of 31 Mar: the actual equals the cumulative actual on that date.
      expect(reg.actual_to_date).toBe(t.values.summary!.find((r) => r.metric === "registered")!.actual);
      expect(reg.last_days).toMatchObject({ days: 14, from: "2025-03-18", to: "2025-03-31" });
      const daily = reg.last_days!.daily;
      const mean = daily.reduce((a, b) => a + b, 0) / daily.length;
      expect(reg.run_rate!.projected).toBeCloseTo(reg.actual_to_date! + mean * 13, 1);
      // Trend: least squares through (1..14, daily), extended over days 15..27, each day floored at 0.
      const n = daily.length;
      const ts = daily.map((_, i) => i + 1);
      const tBar = ts.reduce((a, b) => a + b, 0) / n;
      const slope = ts.reduce((s, t, i) => s + (t - tBar) * (daily[i] - mean), 0) / ts.reduce((s, t) => s + (t - tBar) ** 2, 0);
      const intercept = mean - slope * tBar;
      let future = 0;
      for (let t2 = n + 1; t2 <= n + 13; t2++) future += Math.max(0, intercept + slope * t2);
      expect(reg.trend!.projected).toBeCloseTo(reg.actual_to_date! + future, 1);
      expect(reg.target).toBe(3_200);
      expect(reg.required_daily_pace).toBeCloseTo((3_200 - reg.actual_to_date!) / 13, 3);
      expect(p.method).toMatch(/least-squares/);
      // Visitors need a show-up assumption before the event.
      const visitors = p.values.metrics.find((m) => m.metric === "unique_external_visitors")!;
      expect(visitors.run_rate).toBeNull();
      expect(visitors.reason).toMatch(/show-up assumption/);
    }, LIVE_TIMEOUT);

    it("returns the actuals, and says so, for a range that ends after the event", async () => {
      const p = await metrics.projection({ datasetId: CF });
      expect(p.values).toMatchObject({
        status: "actual",
        actuals: { identified: 3_500, registered: 2_800, confirmed: 2_500, attended: 1_925, spend_inr: 274_000, unique_external_visitors: 2_050 },
      });
      expect(p.notes.join(" ")).toMatch(/Actuals, not a projection/);
    }, LIVE_TIMEOUT);
  });

  describe("5. week on week", () => {
    it("compares the week ending on `to` with the week before, and its drivers explain the change", async () => {
      const [w, week] = await Promise.all([
        metrics.wow({ datasetId: CF, to: "2025-03-31" }),
        metrics.funnel({ datasetId: CF, from: "2025-03-25", to: "2025-03-31" }),
      ]);
      expect(w.values.current_week).toEqual({ from: "2025-03-25", to: "2025-03-31" });
      expect(w.values.previous_week).toEqual({ from: "2025-03-18", to: "2025-03-24" });
      expect(w.values.totals.registered.current).toBe(stage(week, "registered").count);
      // Totals are the sum of the campaigns.
      const change = w.values.campaigns.reduce((n, c) => n + c.metrics.registered.change!, 0);
      expect(w.values.totals.registered.change).toBe(change);
      // At most 3 drivers, largest first; each one's share is of the total change.
      const d = w.values.top_drivers;
      expect(d.length).toBeGreaterThan(0);
      expect(d.length).toBeLessThanOrEqual(3);
      for (let i = 1; i < d.length; i++) expect(Math.abs(d[i - 1].contribution)).toBeGreaterThanOrEqual(Math.abs(d[i].contribution));
      for (const x of d) {
        expect(["traffic", "conversion"]).toContain(x.effect);
        expect(x.share_of_total_change).toBeCloseTo(x.contribution / change, 4);
      }
    }, LIVE_TIMEOUT);

    it("splits each campaign's change into traffic and conversion effects that add up", async () => {
      const w = await metrics.wow({ datasetId: CF, to: "2025-03-31", campaignId: "C02" });
      const c = w.values.campaigns[0].metrics;
      const s0 = c.sessions.previous!;
      const r0 = c.registered.previous!;
      const traffic = (c.sessions.current! - s0) * (r0 / s0);
      const byEffect = Object.fromEntries(w.values.top_drivers.map((x) => [x.effect, x.contribution]));
      expect(byEffect.traffic ?? 0).toBeCloseTo(traffic, 1);
      expect((byEffect.traffic ?? 0) + (byEffect.conversion ?? 0)).toBeCloseTo(c.registered.change!, 1);
    }, LIVE_TIMEOUT);

    it("ranks spend changes by campaign when the driver metric is spend", async () => {
      const w = await metrics.wow({ datasetId: CF, to: "2025-03-31", driverMetric: "spend_inr" });
      for (const x of w.values.top_drivers) expect(x.effect).toBe("campaign_change");
    }, LIVE_TIMEOUT);
  });

  describe("6. bottleneck", () => {
    it("compares each stage with the dataset's median conversion for that stage", async () => {
      const b = await metrics.bottleneck({ datasetId: CF });
      const showUp = median(campaigns.map((c) => c.show_up_rate!));
      const medians = b.inputs.stage_medians as { stage: string; median: number }[];
      expect(medians.find((m) => m.stage === "attended")!.median).toBeCloseTo(showUp, 6);
      // C02's worst per-person stage is show-up (58.6% vs the median).
      const c02 = b.values.campaigns.find((c) => c.campaign_id === "C02")!;
      expect(c02.per_person_bottleneck).toMatchObject({ stage: "attended", numerator: 340, denominator: 580 });
      expect(c02.per_person_bottleneck!.gap_vs_median).toBeCloseTo((340 / 580 - showUp) / showUp, 5);
      // The dataset's bottleneck is the most negative gap of all.
      const gaps = b.values.campaigns.map((c) => c.bottleneck!.gap_vs_median!);
      expect(b.values.bottleneck!.gap_vs_median).toBe(Math.min(...gaps));
      expect(b.values.per_person_bottleneck).toMatchObject({ campaign_id: "C02", stage: "attended" });
    }, LIVE_TIMEOUT);
  });

  describe("7. threshold status", () => {
    it("evaluates the team-default thresholds (assumptions): C02 is a stop, C04 a scale", async () => {
      const t = await metrics.thresholdStatus({ datasetId: CF });
      const status = (id: string) => t.values.campaigns.find((c) => c.campaign_id === id)?.status;
      expect(t.values.rules).toHaveLength(14);
      expect(status("C02")).toBe("stop"); // Rs 273.53 per attendee is past Rs 250; 58.6% show-up is below 60%
      expect(status("C04")).toBe("scale"); // Rs 80.52 and 91.7%
      expect(status("C01")).toBe("change"); // Rs 107.69 is between Rs 100 and Rs 250
      for (const r of t.values.rules) expect(r.is_assumption).toBe(true);
      expect(t.notes.join(" ")).toMatch(/assumptions/);
    }, LIVE_TIMEOUT);
  });

  describe("errors", () => {
    it("refuses an unknown dataset or campaign, and a range that ends before it starts", async () => {
      await expect(metrics.funnel({ datasetId: "nope" })).rejects.toThrow(/Unknown dataset "nope"/);
      await expect(metrics.funnel({ datasetId: CF, campaignId: "C99" })).rejects.toThrow(/Unknown campaign "C99"/);
      await expect(metrics.funnel({ datasetId: CF, from: "2025-04-02", to: "2025-04-01" })).rejects.toThrow(/starts .* after it ends/);
    }, LIVE_TIMEOUT);
  });
});
