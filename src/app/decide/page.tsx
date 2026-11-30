import type { Metadata } from "next";
import { Suspense } from "react";

import { AssumptionTag } from "@/components/assumption-tag";
import { BudgetSimulator } from "@/components/decide/budget-simulator";
import { StatusBadge } from "@/components/decide/status-badge";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getActiveDatasetId } from "@/lib/active-dataset";
import { formatCount } from "@/lib/format";
import { METRIC_LABELS, RICE_ASSUMPTIONS, decidingRules, formatMetricValue, riceList, thresholdReason } from "@/lib/metrics/decide";
import { getMetrics } from "@/lib/metrics/server";

export const metadata: Metadata = { title: "Decide" };

export default function DecidePage() {
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 p-4 sm:p-6">
      <PageHeader href="/decide" />
      <Suspense fallback={<Skeleton className="h-96 w-full" />}>
        <DecideContent />
      </Suspense>
    </div>
  );
}

async function DecideContent() {
  const datasetId = await getActiveDatasetId();
  const metrics = getMetrics();
  const [campaigns, thresholds, bottleneck] = await Promise.all([
    metrics.campaigns({ datasetId }),
    metrics.thresholdStatus({ datasetId }),
    metrics.bottleneck({ datasetId }),
  ]);
  const rows = campaigns.values.campaigns;
  const deciding = decidingRules(thresholds.values.rules);
  const rice = riceList(bottleneck.values, rows);
  const range = `${campaigns.from} to ${campaigns.to}`;

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Scale, change or stop</CardTitle>
          <CardDescription>
            Each campaign against its threshold over {range}. Scale when the metric reaches the scale mark, stop when it is past
            the stop mark, change in between; watch when there are fewer than 30 confirmed or the campaign has not started.{" "}
            <AssumptionTag title="Thresholds are team-set rules, not sourced facts." />
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-2 pr-3">Campaign</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Metric</th>
                <th className="py-2 pr-3 text-right">Value</th>
                <th className="py-2 pr-3 text-right">Scale at</th>
                <th className="py-2 pr-3 text-right">Stop past</th>
                <th className="py-2">Reason</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const r = deciding.get(c.campaign_id);
                return (
                  <tr key={c.campaign_id} className="border-t align-top">
                    <td className="py-2 pr-3">
                      <div className="font-medium">{c.campaign_name}</div>
                      <code className="text-xs text-muted-foreground">{c.campaign_id}</code>
                    </td>
                    {r ? (
                      <>
                        <td className="py-2 pr-3"><StatusBadge status={r.status} /></td>
                        <td className="py-2 pr-3">{METRIC_LABELS[r.metric] ?? r.metric}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{formatMetricValue(r.metric, r.value)}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{formatMetricValue(r.metric, r.scale_at)}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{formatMetricValue(r.metric, r.stop_at)}</td>
                        <td className="py-2 text-muted-foreground">
                          {thresholdReason(r)}
                          {thresholds.values.rules
                            .filter((o) => o.campaign_id === c.campaign_id && o.threshold_id !== r.threshold_id)
                            .map((o) => (
                              <div key={o.threshold_id} className="text-xs">
                                Also: {METRIC_LABELS[o.metric] ?? o.metric} {formatMetricValue(o.metric, o.value)} →{" "}
                                <span className="uppercase">{o.status ?? "no status"}</span>
                              </div>
                            ))}
                        </td>
                      </>
                    ) : (
                      <td colSpan={6} className="py-2 text-muted-foreground">
                        No threshold set for this campaign
                        {c.cost_per_attendee.status === "not_modelled" ? " (its spend is not modelled)." : "."}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {thresholds.values.rules.length === 0 && (
            <p className="mt-3 text-sm text-muted-foreground">
              This dataset has no thresholds yet: the team sets them per campaign in the thresholds table.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Budget-move simulator</CardTitle>
          <CardDescription>Move money between campaigns and see the projected change in attendees.</CardDescription>
        </CardHeader>
        <CardContent>
          <BudgetSimulator campaigns={rows} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Priorities (RICE)</CardTitle>
          <CardDescription>
            One action per campaign, at its weakest per-person funnel stage against the dataset median. Score = reach × impact ×
            confidence ÷ effort. Reach is sourced (people at that stage); the other three are assumptions.
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {rice.length === 0 ? (
            <p className="text-sm text-muted-foreground">No campaign is below the dataset median on a per-person stage.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3">#</th>
                  <th className="py-2 pr-3">Action</th>
                  <th className="py-2 pr-3">Evidence</th>
                  <th className="py-2 pr-3 text-right">Reach</th>
                  <th className="py-2 pr-3 text-right">Impact <AssumptionTag title={RICE_ASSUMPTIONS.impact} /></th>
                  <th className="py-2 pr-3 text-right">Confidence <AssumptionTag title={RICE_ASSUMPTIONS.confidence} /></th>
                  <th className="py-2 pr-3 text-right">Effort <AssumptionTag title={RICE_ASSUMPTIONS.effort} /></th>
                  <th className="py-2 text-right">RICE</th>
                </tr>
              </thead>
              <tbody>
                {rice.map((x, i) => (
                  <tr key={x.campaignId} className="border-t align-top">
                    <td className="py-2 pr-3 tabular-nums">{i + 1}</td>
                    <td className="py-2 pr-3">
                      <div className="font-medium">{x.campaignName}</div>
                      <div className="text-muted-foreground">{x.action}</div>
                    </td>
                    <td className="py-2 pr-3 text-muted-foreground">{x.stageLabel}: {x.evidence}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{formatCount(x.reach)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{x.impact}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{Math.round(x.confidence * 100)}%</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{x.effort}</td>
                    <td className="py-2 text-right font-semibold tabular-nums">{formatCount(x.score)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
