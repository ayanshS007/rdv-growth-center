/**
 * SQL helpers of the metrics layer that the API does not expose, tested
 * through the Management API (live database).
 */
import { describe, expect, it } from "vitest";

import { HAS_MANAGEMENT_API, managementRunner } from "@/test/live-database";

const LIVE_TIMEOUT = 60_000;

describe.skipIf(!HAS_MANAGEMENT_API)("metrics SQL helpers (live database)", () => {
  it("classifies thresholds as scale / watch / change / stop in either direction", async () => {
    const runner = managementRunner();
    // [value, direction, scale_at, change_at, stop_at, expected]
    const cases: [number | null, string, number, number, number, string | null][] = [
      [0.8, "higher_is_better", 0.72, 0.6, 0.5, "scale"],
      [0.72, "higher_is_better", 0.72, 0.6, 0.5, "scale"],
      [0.66, "higher_is_better", 0.72, 0.6, 0.5, "watch"],
      [0.6, "higher_is_better", 0.72, 0.6, 0.5, "watch"],
      [0.55, "higher_is_better", 0.72, 0.6, 0.5, "change"],
      [0.5, "higher_is_better", 0.72, 0.6, 0.5, "stop"],
      [0.4, "higher_is_better", 0.72, 0.6, 0.5, "stop"],
      [60, "lower_is_better", 67.32, 100.98, 134.64, "scale"],
      [84.86, "lower_is_better", 67.32, 100.98, 134.64, "watch"],
      [100.98, "lower_is_better", 67.32, 100.98, 134.64, "watch"],
      [120, "lower_is_better", 67.32, 100.98, 134.64, "change"],
      [134.64, "lower_is_better", 67.32, 100.98, 134.64, "stop"],
      [null, "lower_is_better", 67.32, 100.98, 134.64, null],
    ];
    const values = cases
      .map(([v, d, s, c, st], i) => `(${i}, ${v ?? "null"}::numeric, '${d}', ${s}, ${c}, ${st})`)
      .join(", ");
    const rows = await runner.query<{ i: number; status: string | null }>(
      `select i, metrics.classify_threshold(v, d, s, c, st) as status from (values ${values}) as t(i, v, d, s, c, st) order by i`,
    );
    expect(rows.map((r) => r.status)).toEqual(cases.map((c) => c[5]));
  }, LIVE_TIMEOUT);

  it("projects a series by run-rate and by a least-squares trend floored at 0", async () => {
    const runner = managementRunner();
    const [row] = await runner.query<{ p: unknown }>(
      "select metrics.project_series(100, array[2, 4, 6, 8]::numeric[], 3) as p",
    );
    const p = (typeof row.p === "string" ? JSON.parse(row.p) : row.p) as Record<string, Record<string, number>>;
    // mean 5 -> 100 + 5 x 3; the line y = 2t gives 10 + 12 + 14 over days 5..7.
    expect(p.run_rate).toEqual({ daily_rate: 5, projected: 115 });
    expect(p.trend).toMatchObject({ slope_per_day: 2, intercept: 0, next_day_rate: 10, projected: 136 });
    const [down] = await runner.query<{ p: unknown }>("select metrics.project_series(10, array[6, 4, 2]::numeric[], 5) as p");
    const d = (typeof down.p === "string" ? JSON.parse(down.p) : down.p) as Record<string, Record<string, number>>;
    expect(d.trend.projected).toBe(10); // the line reaches 0 on day 4 and stays at 0
  }, LIVE_TIMEOUT);

  it("reads the tables directly (no materialized view): an uncommitted edit changes the next call", async () => {
    const runner = managementRunner();
    // In one transaction that is rolled back (the exception): turn one C02 attendee into an
    // internal person and read C02 again. Nothing is committed and nothing is logged.
    const sql = `do $t$
declare before jsonb; after jsonb; pid text;
begin
  before := public.metrics_campaigns('campusfest_2025', null, null, 'C02') -> 'values' -> 'campaigns' -> 0;
  select c.person_id into pid from public.checkins c join public.registrations r using (dataset_id, person_id)
   where c.dataset_id = 'campusfest_2025' and r.campaign_id = 'C02' and c.result = 'admitted' and c.verification = 'verified'
   order by c.person_id limit 1;
  update public.people set person_type = 'internal' where dataset_id = 'campusfest_2025' and person_id = pid;
  after := public.metrics_campaigns('campusfest_2025', null, null, 'C02') -> 'values' -> 'campaigns' -> 0;
  raise exception 'ROLLBACK %/%', before ->> 'attended', after ->> 'attended';
end $t$`;
    await expect(runner.query(sql)).rejects.toThrow(/ROLLBACK 340\/339/);
    const [row] = await runner.query<{ attended: string }>(
      "select public.metrics_campaigns('campusfest_2025', null, null, 'C02') -> 'values' -> 'campaigns' -> 0 ->> 'attended' as attended",
    );
    expect(Number(row.attended)).toBe(340);
  }, LIVE_TIMEOUT);
});
