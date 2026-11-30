import { describe, expect, it } from "vitest";

import { decidingRules, riceList, simulateBudgetMove, thresholdReason } from "./decide";
import type { BottleneckValues, CampaignMetrics, ThresholdRule } from "./engine";

const campaign = (id: string, spend: number, attended: number, modelled = true): CampaignMetrics =>
  ({
    campaign_id: id,
    campaign_name: id,
    spend_inr: spend,
    confirmed: 200,
    attended,
    cost_per_attendee: modelled
      ? { value: spend / attended, status: "ok", reason: null }
      : { value: null, status: "not_modelled", reason: "not modelled" },
  }) as CampaignMetrics;

describe("simulateBudgetMove", () => {
  // campusfest_2025 known values: C02 Rs 93,000 / 340 attendees, C04 Rs 31,000 / 385.
  const cs = [campaign("C02", 93_000, 340), campaign("C04", 31_000, 385), campaign("AO", 0, 100, false)];

  it("moves attendees at each campaign's cost per attendee", () => {
    const r = simulateBudgetMove(cs, { fromId: "C02", toId: "C04", amountInr: 10_000 });
    expect(r.ok).toBe(true);
    expect(r.attendeesLost).toBeCloseTo(10_000 / (93_000 / 340), 6);
    expect(r.attendeesGained).toBeCloseTo(10_000 / (31_000 / 385), 6);
    expect(r.netAttendees).toBeCloseTo(124.19 - 36.56, 1);
    expect(r.exceedsSourceSpend).toBe(false);
  });

  it("refuses campaigns whose spend is not modelled, the same campaign, and amounts of 0", () => {
    expect(simulateBudgetMove(cs, { fromId: "AO", toId: "C04", amountInr: 1 }).error).toMatch(/not modelled/);
    expect(simulateBudgetMove(cs, { fromId: "C04", toId: "C04", amountInr: 1 }).ok).toBe(false);
    expect(simulateBudgetMove(cs, { fromId: "C02", toId: "C04", amountInr: 0 }).ok).toBe(false);
    expect(simulateBudgetMove(cs, { fromId: "C04", toId: "C02", amountInr: 40_000 }).exceedsSourceSpend).toBe(true);
  });
});

describe("threshold reasons", () => {
  const rule = (over: Partial<ThresholdRule>): ThresholdRule =>
    ({ campaign_id: "B3", metric: "show_up_rate", direction: "higher_is_better", value: 0.662, scale_at: 0.72, change_at: 0.6, stop_at: 0.5, status: "change", reason: null, ...over }) as ThresholdRule;

  it("says why in one line", () => {
    expect(thresholdReason(rule({}))).toBe("Show-up rate 66.2% has not reached the scale mark 72.0% but is not past the stop mark 50.0%.");
    expect(thresholdReason(rule({ status: "watch", reason: "fewer than 30 confirmed (12)" }))).toBe("Watch: fewer than 30 confirmed (12).");
    expect(thresholdReason(rule({ metric: "cost_per_attendee", direction: "lower_is_better", value: 13.95, scale_at: 17.26, status: "scale" }))).toMatch(/at or below the scale mark ₹17.26/);
  });

  it("picks each campaign's worst rule", () => {
    const m = decidingRules([rule({ status: "scale" }), rule({ status: "change", metric: "cost_per_attendee" })]);
    expect(m.get("B3")!.metric).toBe("cost_per_attendee");
  });
});

describe("riceList", () => {
  it("scores each campaign's worst per-person stage by reach x impact x confidence / effort", () => {
    const b = {
      campaigns: [
        { campaign_id: "C02", campaign_name: "Paid Social", per_person_bottleneck: { stage: "attended", label: "Confirmed to attended", rate: 0.586, median: 0.859, gap_vs_median: -0.318, numerator: 340, denominator: 580 } },
        { campaign_id: "C04", campaign_name: "College", per_person_bottleneck: { stage: "registered", rate: 0.9, median: 0.85, gap_vs_median: 0.05, denominator: 500 } },
      ],
    } as unknown as BottleneckValues;
    const items = riceList(b, [campaign("C02", 93_000, 340)]);
    expect(items).toHaveLength(1); // C04 is above the median: no action
    expect(items[0]).toMatchObject({ campaignId: "C02", reach: 580, impact: 3, confidence: 1, effort: 1, score: 1740 });
  });
});
