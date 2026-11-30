import type { Metadata } from "next";
import { Suspense } from "react";

import { DateRangeForm, RangeGuard, parseRange } from "@/components/date-range";
import { StatusBadge } from "@/components/decide/status-badge";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getActiveDatasetId } from "@/lib/active-dataset";
import { formatCount, formatInr, formatPercent } from "@/lib/format";
import { getMetrics } from "@/lib/metrics/server";

export const metadata: Metadata = { title: "Diagnose" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function DiagnosePage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 p-4 sm:p-6">
      <PageHeader href="/diagnose" />
      <Suspense fallback={<Skeleton className="h-96 w-full" />}>
        <RangeGuard searchParams={searchParams} render={(sp) => DiagnoseContent({ searchParams: sp })} />
      </Suspense>
    </div>
  );
}

async function DiagnoseContent({ searchParams }: { searchParams: SearchParams }) {
  const datasetId = await getActiveDatasetId();
  const { from, to } = parseRange(await searchParams);
  const q = { datasetId, from, to };
  const metrics = getMetrics();
  const [campaigns, bottleneck, thresholds, wow] = await Promise.all([
    metrics.campaigns(q),
    metrics.bottleneck(q),
    metrics.thresholdStatus(q),
    metrics.wow(q),
  ]);
  const status = new Map(thresholds.values.campaigns.map((c) => [c.campaign_id, c.status]));
  const board = [...campaigns.values.campaigns].sort(
    (a, b) => (b.plan?.attended_vs_plan ?? -1) - (a.plan?.attended_vs_plan ?? -1) || b.attended - a.attended,
  );
  const hasPlans = board.some((c) => c.plan?.planned_attendees);
  const bn = bottleneck.values.bottleneck;
  const pp = bottleneck.values.per_person_bottleneck;

  return (
    <>
      <DateRangeForm from={campaigns.from} to={campaigns.to} action="/diagnose" />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Bottleneck</CardTitle>
            <CardDescription>The funnel stage furthest below the dataset&apos;s median conversion for that stage.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-sm">
            {pp && (
              <div>
                <div className="font-medium">
                  Per-person: {pp.campaign_name} · {pp.label}
                </div>
                <div className="text-muted-foreground">
                  {formatPercent(pp.rate)} vs median {formatPercent(pp.median)} ({formatPercent(pp.gap_vs_median)} vs median).
                  {(() => {
                    const c = bottleneck.values.campaigns.find((x) => x.campaign_id === pp.campaign_id)?.per_person_bottleneck;
                    return c ? ` Evidence: ${formatCount(c.numerator)} of ${formatCount(c.denominator)} people.` : "";
                  })()}
                </div>
              </div>
            )}
            {bn && (
              <div>
                <div className="font-medium">
                  Any stage: {bn.campaign_name} · {bn.label}
                </div>
                <div className="text-muted-foreground">
                  {formatPercent(bn.rate, 2)} vs median {formatPercent(bn.median, 2)} ({formatPercent(bn.gap_vs_median)}).
                  {bn.rate_kind !== "per_person" ? " Anonymous counts: channel mix drives this rate." : ""}
                </div>
              </div>
            )}
            <p className="text-xs text-muted-foreground">{bottleneck.method}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Week on week: what drove registrations</CardTitle>
            <CardDescription>
              {wow.values.current_week.from} to {wow.values.current_week.to} vs the week before: {formatCount(wow.values.totals.registered.previous)} →{" "}
              {formatCount(wow.values.totals.registered.current)} ({formatPercent(wow.values.totals.registered.pct_change)}).
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm">
            <ol className="flex list-decimal flex-col gap-1 pl-5">
              {wow.values.top_drivers.map((d) => (
                <li key={`${d.campaign_id}-${d.effect}`}>
                  {d.campaign_name}: {d.effect} effect {d.contribution > 0 ? "+" : ""}
                  {d.contribution.toFixed(1)} registrations
                </li>
              ))}
              {wow.values.top_drivers.length === 0 && <li className="list-none text-muted-foreground">No change to explain.</li>}
            </ol>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Leaderboard vs target</CardTitle>
          <CardDescription>
            {hasPlans
              ? "Attended against each campaign's own planned attendees (campaign_plans)."
              : "This dataset has no per-campaign targets (only dataset targets), so campaigns are ranked by attended."}
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                {["#", "Campaign", "Attended", "Planned", "vs plan", "Show-up", "Cost / attendee", "Status"].map((h) => (
                  <th key={h} className="py-2 pr-3">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {board.map((c, i) => (
                <tr key={c.campaign_id} className="border-t tabular-nums">
                  <td className="py-2 pr-3">{i + 1}</td>
                  <td className="py-2 pr-3">{c.campaign_name}</td>
                  <td className="py-2 pr-3">{formatCount(c.attended)}</td>
                  <td className="py-2 pr-3">{formatCount(c.plan?.planned_attendees)}</td>
                  <td className="py-2 pr-3">{c.plan?.attended_vs_plan ? `${c.plan.attended_vs_plan >= 1 ? "+" : ""}${formatPercent(c.plan.attended_vs_plan - 1)}` : "–"}</td>
                  <td className="py-2 pr-3">{formatPercent(c.show_up_rate)}</td>
                  <td className="py-2 pr-3">{c.cost_per_attendee.value === null ? c.cost_per_attendee.reason : formatInr(c.cost_per_attendee.value, 2)}</td>
                  <td className="py-2 pr-3">{status.has(c.campaign_id) ? <StatusBadge status={status.get(c.campaign_id) ?? null} /> : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </>
  );
}
