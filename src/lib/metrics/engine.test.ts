import { describe, expect, it } from "vitest";

import { MetricsError, createMetrics, metricsCallSql, supabaseRpc } from "./engine";

describe("metricsCallSql", () => {
  it("names every argument, casts dates and skips nulls", () => {
    expect(
      metricsCallSql("metrics_wow", {
        p_dataset_id: "campusfest_2025",
        p_from: null,
        p_to: "2025-03-31",
        p_campaign_id: "C02",
        p_metric: "registered",
      }),
    ).toBe(
      "select public.metrics_wow(p_dataset_id => 'campusfest_2025', p_to => '2025-03-31'::date, " +
        "p_campaign_id => 'C02', p_metric => 'registered') as result",
    );
    expect(metricsCallSql("metrics_projection", { p_dataset_id: "x", p_show_up_rate: 0.72 })).toBe(
      "select public.metrics_projection(p_dataset_id => 'x', p_show_up_rate => 0.72) as result",
    );
  });

  it("quotes values and refuses odd argument names", () => {
    expect(metricsCallSql("metrics_funnel", { p_dataset_id: "a'b" })).toContain("'a''b'");
    expect(() => metricsCallSql("metrics_funnel", { "p_x; drop": "1" })).toThrow(/bad argument name/);
    expect(() => metricsCallSql("metrics_funnel", { p_show_up_rate: Number.NaN })).toThrow(/bad number/);
  });
});

describe("createMetrics", () => {
  const envelope = (metric: string) => ({
    metric,
    dataset_id: "campusfest_2025",
    is_simulated: false,
    from: "2025-01-15",
    to: "2025-04-20",
    campaign_id: null,
    values: {},
    inputs: {},
    method: "m",
    notes: [],
  });

  it("sends the query as named arguments to the right function", async () => {
    const calls: [string, unknown][] = [];
    const metrics = createMetrics(async (fn, args) => {
      calls.push([fn, args]);
      return envelope(fn.replace(/^metrics_/, ""));
    });
    await metrics.funnel({ datasetId: "campusfest_2025", to: "2025-03-31" });
    await metrics.projection({ datasetId: "rdv_2026_plan", showUpRate: 0.7 });
    await metrics.wow({ datasetId: "rdv_2026_plan", campaignId: "RDV-B3" });
    await metrics.thresholdStatus({ datasetId: "rdv_2026_plan" });
    expect(calls).toEqual([
      ["metrics_funnel", { p_dataset_id: "campusfest_2025", p_from: null, p_to: "2025-03-31", p_campaign_id: null }],
      [
        "metrics_projection",
        { p_dataset_id: "rdv_2026_plan", p_from: null, p_to: null, p_campaign_id: null, p_show_up_rate: 0.7 },
      ],
      [
        "metrics_wow",
        { p_dataset_id: "rdv_2026_plan", p_from: null, p_to: null, p_campaign_id: "RDV-B3", p_metric: "registered" },
      ],
      ["metrics_threshold_status", { p_dataset_id: "rdv_2026_plan", p_from: null, p_to: null, p_campaign_id: null }],
    ]);
  });

  it("rejects a result that is not the expected envelope", async () => {
    const metrics = createMetrics(async () => envelope("campaigns"));
    await expect(metrics.funnel({ datasetId: "x" })).rejects.toThrow(MetricsError);
  });

  it("turns a Supabase error into a MetricsError naming the function", async () => {
    const rpc = supabaseRpc({ rpc: async () => ({ data: null, error: { message: 'Unknown dataset "x"' } }) });
    await expect(createMetrics(rpc).funnel({ datasetId: "x" })).rejects.toThrow('metrics_funnel: Unknown dataset "x"');
  });
});
