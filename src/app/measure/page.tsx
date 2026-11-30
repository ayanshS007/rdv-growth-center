import type { Metadata } from "next";
import { Suspense } from "react";

import { AssumptionTag } from "@/components/assumption-tag";
import { DateRangeForm, RangeGuard, parseRange } from "@/components/date-range";
import { FunnelChart, TrendChart } from "@/components/measure/charts";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getActiveDatasetId } from "@/lib/active-dataset";
import { formatCount, formatInr, formatPercent } from "@/lib/format";
import { getMetrics } from "@/lib/metrics/server";

export const metadata: Metadata = { title: "Measure" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function MeasurePage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 p-4 sm:p-6">
      <PageHeader href="/measure" />
      <Suspense fallback={<Skeleton className="h-96 w-full" />}>
        <RangeGuard searchParams={searchParams} render={(sp) => MeasureContent({ searchParams: sp })} />
      </Suspense>
    </div>
  );
}

function Kpi({ title, value, detail, extra }: { title: string; value: string; detail: string; extra?: React.ReactNode }) {
  return (
    <Card>
      <CardHeader className="pb-1">
        <CardDescription>{title}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      <CardContent className="text-xs text-muted-foreground">
        {detail} {extra}
      </CardContent>
    </Card>
  );
}

async function MeasureContent({ searchParams }: { searchParams: SearchParams }) {
  const datasetId = await getActiveDatasetId();
  const { from, to } = parseRange(await searchParams);
  const q = { datasetId, from, to };
  const metrics = getMetrics();
  const [targets, funnel, campaigns, projection] = await Promise.all([
    metrics.targets(q),
    metrics.funnel(q),
    metrics.campaigns(q),
    metrics.projection(q),
  ]);
  const row = (m: string) => targets.values.summary?.find((r) => r.metric === m);
  const visitors = row("unique_external_visitors");
  const registered = row("registered");
  const pacing = targets.values.budget_pacing;
  const stage = (s: string) => funnel.values.stages.find((x) => x.stage === s)!;
  const proj = projection.values;
  const projReg = proj.status === "projection" ? proj.metrics.find((m) => m.metric === "registered") : null;

  return (
    <>
      <div className="flex flex-col gap-1">
        <DateRangeForm from={funnel.from} to={funnel.to} action="/measure" />
        <p className="text-xs text-muted-foreground">
          Range {funnel.from} to {funnel.to} (days in {String(funnel.inputs.time_zone)}). Targets and cumulative actuals are as of the end of the range.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi
          title="Unique external visitors (attendees)"
          value={formatCount(visitors?.actual)}
          detail={`Target ${formatCount(visitors?.target)} · ${formatPercent(visitors?.attainment)} of target (${targets.values.target_version ?? "no target"})`}
        />
        <Kpi
          title="Registered external people"
          value={formatCount(registered?.actual)}
          detail={`Target ${formatCount(registered?.target)} · ${formatPercent(registered?.attainment)} of target`}
        />
        <Kpi
          title="Spend vs budget"
          value={formatInr(pacing.spend_to_date_inr)}
          detail={`Budget ${formatInr(pacing.budget_inr)} · ${formatPercent(pacing.spend_vs_budget)} used · ${formatPercent(pacing.spend_vs_plan)} of plan to date`}
          extra={<AssumptionTag title={pacing.assumption} />}
        />
        <Kpi
          title="Cost per attendee"
          value={funnel.values.cost_per_attendee_status === "ok" ? formatInr(funnel.values.cost_per_attendee, 2) : formatInr(funnel.values.modelled_cost_per_attendee, 2)}
          detail={
            funnel.values.cost_per_attendee_status === "ok"
              ? `Spend in range ÷ ${formatCount(stage("attended").count)} attended`
              : funnel.values.cost_per_attendee_status === "no_attendees"
                ? "No attendees yet in the range"
                : `Modelled campaigns only: spend of ${funnel.values.unmodelled_spend_campaigns.join(", ")} is not modelled`
          }
        />
        {proj.status === "projection" && projReg ? (
          <Kpi
            title={`Registrations projected by ${proj.horizon}`}
            value={formatCount(projReg.run_rate?.projected)}
            detail={`Run-rate; trend ${formatCount(projReg.trend?.projected)} · target ${formatCount(projReg.target)} · needs ${formatCount(projReg.required_daily_pace)}/day`}
            extra={<AssumptionTag title={projection.method} />}
          />
        ) : (
          <Kpi
            title="Projection"
            value={proj.status === "actual" ? formatCount(proj.actuals.registered) : "–"}
            detail={proj.status === "actual" ? `Actual registrations: the event ended on ${proj.horizon}, nothing to project` : ""}
          />
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Funnel</CardTitle>
            <CardDescription>People stages; conversion from the stage before. Anonymous counts below.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <FunnelChart
              data={[
                ...["identified", "registered", "confirmed", "attended"].map((s) => ({ label: stage(s).label, count: stage(s).count })),
                ...(funnel.values.visitors.unique_external_visitors !== null
                  ? [{ label: "Visitors incl. walk-ins", count: funnel.values.visitors.unique_external_visitors }]
                  : []),
              ]}
            />
            <table className="w-full text-xs">
              <tbody>
                {funnel.values.stages.map((s) => (
                  <tr key={s.stage} className="border-t">
                    <td className="py-1">{s.label}</td>
                    <td className="py-1 text-right tabular-nums">{formatCount(s.count)}</td>
                    <td className="py-1 text-right tabular-nums">{s.conversion_from_previous === null ? "" : formatPercent(s.conversion_from_previous)}</td>
                    <td className="py-1 pl-2 text-muted-foreground">{s.rate_kind === "not_per_person" ? "not a per-person rate" : s.rate_kind === "anonymous" ? "anonymous counts" : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-muted-foreground">
              Walk-ins: {formatCount(funnel.values.visitors.walk_ins)} (visitors, never attributed to a campaign).
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Daily trend vs target</CardTitle>
            <CardDescription>Cumulative from the start of the records; dashed lines are the target version in force each day.</CardDescription>
          </CardHeader>
          <CardContent>
            <TrendChart
              data={targets.values.daily.map((d) => ({
                date: d.date,
                registered: d.registered,
                registration_goal: d.registration_goal,
                identified: d.identified,
                identified_goal: d.identified_goal,
              }))}
            />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Campaigns</CardTitle>
          <CardDescription>Over the range. Cost per attendee is &quot;not modelled&quot; when a campaign&apos;s spend is not modelled.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                {["Campaign", "Spend", "Impressions", "CTR", "Sessions", "Starts", "Identified", "Registered", "Confirmed", "Attended", "Cost / reg.", "Cost / attendee", "Show-up"].map((h) => (
                  <th key={h} className="py-2 pr-3 whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {campaigns.values.campaigns.map((c) => (
                <tr key={c.campaign_id} className="border-t tabular-nums">
                  <td className="py-2 pr-3 whitespace-nowrap">{c.campaign_name} <code className="text-xs text-muted-foreground">{c.campaign_id}</code></td>
                  <td className="py-2 pr-3">{c.spend_modelled ? formatInr(c.spend_inr) : "not modelled"}</td>
                  <td className="py-2 pr-3">{formatCount(c.impressions)}</td>
                  <td className="py-2 pr-3">{formatPercent(c.ctr, 2)}</td>
                  <td className="py-2 pr-3">{formatCount(c.sessions)}</td>
                  <td className="py-2 pr-3">{formatCount(c.starts)}</td>
                  <td className="py-2 pr-3">{formatCount(c.identified)}</td>
                  <td className="py-2 pr-3">{formatCount(c.registered)}</td>
                  <td className="py-2 pr-3">{formatCount(c.confirmed)}</td>
                  <td className="py-2 pr-3">{formatCount(c.attended)}</td>
                  <td className="py-2 pr-3">{c.cost_per_registration.value === null ? c.cost_per_registration.reason : formatInr(c.cost_per_registration.value, 2)}</td>
                  <td className="py-2 pr-3">{c.cost_per_attendee.value === null ? c.cost_per_attendee.reason : formatInr(c.cost_per_attendee.value, 2)}</td>
                  <td className="py-2 pr-3">{formatPercent(c.show_up_rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </>
  );
}
