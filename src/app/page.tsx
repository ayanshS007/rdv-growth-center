import { Lightbulb, Plus, Target } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { FunnelBars, Sparkline, TrendArea } from "@/components/control/charts";
import { StatusBadge } from "@/components/decide/status-badge";
import { SimulatedBadge } from "@/components/simulated-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { getActiveDataset, getActiveDatasetId } from "@/lib/active-dataset";
import { formatCount, formatInr, formatPercent } from "@/lib/format";
import { listTasks } from "@/lib/manage/tasks";
import { METRIC_LABELS, decidingRules, formatMetricValue, thresholdReason } from "@/lib/metrics/decide";
import { getMetrics } from "@/lib/metrics/server";

export const metadata: Metadata = { title: "Control Center" };

const card = "rounded-2xl border border-border bg-card p-5 shadow-[0_1px_2px_rgb(31_42_122/0.04),0_4px_16px_rgb(31_42_122/0.05)]";
const label = "text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";

export default function ControlCenter() {
  return (
    <div className="mx-auto flex max-w-[1400px] flex-col gap-5 p-4 sm:p-6">
      <Suspense fallback={<Skeleton className="h-8 w-80" />}>
        <Heading />
      </Suspense>
      <Suspense fallback={<LoadingGrid />}>
        <Board />
      </Suspense>
    </div>
  );
}

async function Heading() {
  const ds = await getActiveDataset();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <h1 className="text-2xl font-semibold tracking-tight text-navy">Control Center</h1>
      <span className="text-sm text-muted-foreground">{ds.label}</span>
      {ds.isSimulated && <SimulatedBadge />}
    </div>
  );
}

function LoadingGrid() {
  return (
    <div className="flex flex-col gap-5">
      <Skeleton className="h-40 w-full rounded-2xl" />
      <div className="grid gap-5 lg:grid-cols-2">
        <Skeleton className="h-80 rounded-2xl" />
        <Skeleton className="h-80 rounded-2xl" />
      </div>
      <Skeleton className="h-64 w-full rounded-2xl" />
    </div>
  );
}

function Bar({ value, marker, tone = "bg-primary" }: { value: number | null; marker?: number | null; tone?: string }) {
  const pct = Math.max(0, Math.min(1, value ?? 0)) * 100;
  return (
    <div className="relative h-2 w-full overflow-hidden rounded-full bg-muted">
      <div className={`h-full rounded-full ${tone}`} style={{ width: `${pct}%` }} />
      {marker !== null && marker !== undefined && (
        <div className="absolute top-0 h-full w-0.5 bg-navy" style={{ left: `${Math.max(0, Math.min(1, marker)) * 100}%` }} title="Plan to date" />
      )}
    </div>
  );
}

function Delta({ change, pct, unit = "", inverse = false }: { change: number | null | undefined; pct?: number | null; unit?: string; inverse?: boolean }) {
  if (change === null || change === undefined) return <span className="text-xs text-muted-foreground">no week-on-week data</span>;
  const good = inverse ? change <= 0 : change >= 0;
  return (
    <span className={`text-xs font-medium ${good ? "text-status-scale" : "text-status-stop"}`}>
      {change >= 0 ? "▲" : "▼"} {unit}
      {formatCount(Math.abs(change))}
      {pct !== null && pct !== undefined ? ` (${formatPercent(pct)})` : ""} vs last week
    </span>
  );
}

async function Board() {
  const datasetId = await getActiveDatasetId();
  const m = getMetrics();
  const q = { datasetId };
  const [funnel, targets, campaigns, thresholds, bottleneck, wow, tasks] = await Promise.all([
    m.funnel(q),
    m.targets(q),
    m.campaigns(q),
    m.thresholdStatus(q),
    m.bottleneck(q),
    m.wow(q),
    listTasks(datasetId),
  ]);
  const row = (k: string) => targets.values.summary?.find((r) => r.metric === k);
  const visitors = row("unique_external_visitors");
  const registered = row("registered");
  const pacing = targets.values.budget_pacing;
  const daily = targets.values.daily;
  const stage = (s: string) => funnel.values.stages.find((x) => x.stage === s)!;
  const bn = bottleneck.values.per_person_bottleneck;
  const deciding = decidingRules(thresholds.values.rules);
  const status = new Map(thresholds.values.campaigns.map((c) => [c.campaign_id, c.status]));
  const openTasks = tasks.filter((t) => t.status !== "done").slice(0, 6);
  const costValue = funnel.values.cost_per_attendee_status === "ok" ? funnel.values.cost_per_attendee : funnel.values.modelled_cost_per_attendee;
  const plan = pacing.budget_inr && pacing.plan_to_date_inr !== null ? pacing.plan_to_date_inr / pacing.budget_inr : null;

  return (
    <>
      {/* Hero strip */}
      <section className="grid gap-4 xl:grid-cols-[1.3fr_repeat(4,1fr)]">
        <div className="rounded-2xl bg-navy p-5 text-white shadow-md">
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-lime">
            <Target className="size-3.5" aria-hidden /> North star · verified attendees
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-5xl font-bold tabular-nums">{formatCount(visitors?.actual)}</span>
            <span className="text-sm text-white/70">of {formatCount(visitors?.target)} target</span>
          </div>
          <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-white/15">
            <div className="h-full rounded-full bg-lime" style={{ width: `${Math.min(1, visitors?.attainment ?? 0) * 100}%` }} />
          </div>
          <div className="mt-2 text-xs text-white/70">
            {formatPercent(visitors?.attainment)} of target · {targets.values.target_version ?? "no target set"} · walk-ins {formatCount(funnel.values.visitors.walk_ins)}
          </div>
          <div className="mt-2 opacity-90">
            <Sparkline data={daily.map((d) => d.unique_external_visitors)} color="#E3EE7C" />
          </div>
        </div>

        <div className={card}>
          <div className={label}>Registrations vs target</div>
          <div className="mt-1 text-3xl font-semibold tabular-nums text-navy">{formatCount(registered?.actual)}</div>
          <div className="text-xs text-muted-foreground">target {formatCount(registered?.target)} · {formatPercent(registered?.attainment)}</div>
          <Delta change={wow.values.totals.registered?.change} pct={wow.values.totals.registered?.pct_change} />
          <Sparkline data={daily.map((d) => d.registered)} />
        </div>

        <div className={card}>
          <div className={label}>Show-up rate</div>
          <div className="mt-1 text-3xl font-semibold tabular-nums text-navy">{formatPercent(funnel.values.show_up_rate)}</div>
          <div className="text-xs text-muted-foreground">
            {formatCount(stage("attended").count)} attended / {formatCount(stage("confirmed").count)} confirmed
          </div>
          <Delta change={wow.values.totals.attended?.change} pct={wow.values.totals.attended?.pct_change} />
          <Sparkline data={funnel.values.visitors.by_day.map((d) => d.unique_external_visitors)} color="#2E7D4F" />
        </div>

        <div className={card}>
          <div className={label}>Spend vs budget</div>
          <div className="mt-1 text-3xl font-semibold tabular-nums text-navy">{formatInr(pacing.spend_to_date_inr)}</div>
          <div className="text-xs text-muted-foreground">of {formatInr(pacing.budget_inr)} · {formatPercent(pacing.spend_vs_budget)} used</div>
          <div className="my-1.5">
            <Bar value={pacing.spend_vs_budget} marker={plan} tone={(pacing.spend_vs_budget ?? 0) > 1 ? "bg-status-stop" : "bg-primary"} />
          </div>
          <Delta change={wow.values.totals.spend_inr?.change} unit="₹" inverse />
          <Sparkline data={daily.map((d) => d.spend_inr)} color="#1F2A7A" />
        </div>

        <div className={card}>
          <div className={label}>Cost per attendee</div>
          <div className="mt-1 text-3xl font-semibold tabular-nums text-navy">{formatInr(costValue, 2)}</div>
          <div className="text-xs text-muted-foreground">
            {funnel.values.cost_per_attendee_status === "ok"
              ? "spend ÷ attended"
              : funnel.values.cost_per_attendee_status === "no_attendees"
                ? "no attendees yet"
                : "modelled campaigns only (always-on spend not modelled)"}
          </div>
          <Delta change={wow.values.totals.cost_per_registration?.change} unit="₹" inverse />
          <div className="text-[11px] text-muted-foreground">delta: cost per registration</div>
        </div>
      </section>

      {/* Funnel + trend */}
      <section className="grid gap-5 lg:grid-cols-2">
        <div className={card}>
          <div className="mb-2 flex items-center justify-between">
            <div className={label}>Funnel · conversion from the stage before</div>
            {bn && <span className="text-xs text-status-stop">Bottleneck: {bn.campaign_name} · {bn.label}</span>}
          </div>
          <FunnelBars
            data={["identified", "registered", "confirmed", "attended"].map((s) => ({
              label: stage(s).label,
              count: stage(s).count,
              conversion: stage(s).conversion_from_previous === null || s === "identified" ? "" : formatPercent(stage(s).conversion_from_previous),
              bottleneck: bn?.stage === s,
            }))}
          />
          <div className="mt-1 text-[11px] text-muted-foreground">
            Anonymous: {formatCount(stage("impressions").count)} impressions → {formatCount(stage("clicks").count)} clicks →{" "}
            {formatCount(stage("sessions").count)} sessions → {formatCount(stage("starts").count)} starts (not per-person rates).
          </div>
        </div>
        <div className={card}>
          <div className={`${label} mb-2`}>Registrations, cumulative · dashed = target in force</div>
          {daily.length ? (
            <TrendArea data={daily.map((d) => ({ date: d.date, actual: d.registered, target: d.registration_goal }))} label="Registered" />
          ) : (
            <p className="py-16 text-center text-sm text-muted-foreground">No daily data in this range.</p>
          )}
        </div>
      </section>

      {/* Bet board */}
      <section className="flex flex-col gap-3">
        <div className={label}>Bet board · scale / change / stop against each campaign&apos;s threshold (assumptions)</div>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {campaigns.values.campaigns.map((c) => {
            const r = deciding.get(c.campaign_id);
            const gauge =
              r && r.value !== null && r.scale_at !== null && r.stop_at !== null && r.scale_at !== r.stop_at
                ? r.direction === "higher_is_better"
                  ? (r.value - r.stop_at) / (r.scale_at - r.stop_at)
                  : (r.stop_at - r.value) / (r.stop_at - r.scale_at)
                : null;
            const tone = { scale: "bg-status-scale", change: "bg-status-change", stop: "bg-status-stop", watch: "bg-status-watch" }[r?.status ?? "watch"];
            return (
              <div key={c.campaign_id} className={`${card} flex flex-col gap-2`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-navy">{c.campaign_name}</div>
                    <code className="text-[11px] text-muted-foreground">{c.campaign_id}</code>
                  </div>
                  {r ? <StatusBadge status={status.get(c.campaign_id) ?? r.status} /> : <span className="text-[11px] text-muted-foreground">no threshold</span>}
                </div>
                {r ? (
                  <>
                    <div className="flex items-baseline justify-between text-xs">
                      <span className="text-muted-foreground">{METRIC_LABELS[r.metric] ?? r.metric}</span>
                      <span className="font-semibold tabular-nums">{formatMetricValue(r.metric, r.value)}</span>
                    </div>
                    <Bar value={gauge} tone={tone} />
                    <div className="flex justify-between text-[10px] text-muted-foreground">
                      <span>stop {formatMetricValue(r.metric, r.stop_at)}</span>
                      <span>scale {formatMetricValue(r.metric, r.scale_at)}</span>
                    </div>
                    <p className="line-clamp-2 text-[11px] text-muted-foreground">{thresholdReason(r)}</p>
                  </>
                ) : (
                  <p className="text-[11px] text-muted-foreground">No threshold set for this campaign.</p>
                )}
                <div className="mt-auto flex items-center justify-between pt-1">
                  <div>
                    <div className={label}>Cost / attendee</div>
                    <div className="text-sm font-semibold tabular-nums">
                      {c.cost_per_attendee.value === null ? c.cost_per_attendee.reason : formatInr(c.cost_per_attendee.value, 2)}
                    </div>
                  </div>
                  <Link
                    href={`/manage?campaign=${encodeURIComponent(c.campaign_id)}&title=${encodeURIComponent(
                      r?.status ? `${r.status.toUpperCase()}: ${c.campaign_name} (${METRIC_LABELS[r.metric] ?? r.metric} ${formatMetricValue(r.metric, r.value)})` : `Review ${c.campaign_name}`,
                    )}#new-task`}
                    className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
                  >
                    <Plus className="size-3.5" aria-hidden /> Create task
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Tasks + insights */}
      <section className="grid gap-5 lg:grid-cols-2">
        <div className={card}>
          <div className="mb-3 flex items-center justify-between">
            <div className={label}>Open tasks</div>
            <Link href="/manage" className="text-xs text-primary hover:underline">All tasks →</Link>
          </div>
          {openTasks.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No open tasks. Create one from the bet board or ask the Copilot.</p>
          ) : (
            <ul className="flex flex-col divide-y">
              {openTasks.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate font-medium">{t.title}</span>
                  {t.campaign_id && <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] text-secondary-foreground">{t.campaign_id}</span>}
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[11px]">{t.owner_id ?? "no owner"}</span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[11px]">due {t.due_date ?? "–"}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] ${t.status === "blocked" ? "bg-status-stop/15 text-status-stop" : t.status === "doing" ? "bg-primary/15 text-primary" : "bg-lime text-navy"}`}>
                    {t.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className={card}>
          <div className={`${label} mb-3 flex items-center gap-1.5`}>
            <Lightbulb className="size-3.5" aria-hidden /> Insights
          </div>
          <ul className="flex flex-col gap-3 text-sm">
            {bn ? (
              <li className="rounded-xl border-l-4 border-status-stop bg-status-stop/5 p-3">
                <div className="font-medium">Bottleneck: {bn.campaign_name} · {bn.label}</div>
                <div className="text-muted-foreground">
                  {formatPercent(bn.rate)} vs dataset median {formatPercent(bn.median)} ({formatPercent(bn.gap_vs_median)}).
                </div>
              </li>
            ) : (
              <li className="text-muted-foreground">No per-person stage is below the dataset median.</li>
            )}
            <li className={label}>
              What moved registrations · {wow.values.current_week.from} to {wow.values.current_week.to}
            </li>
            {wow.values.top_drivers.length === 0 && <li className="text-muted-foreground">No week-on-week change to explain.</li>}
            {wow.values.top_drivers.map((d) => (
              <li key={`${d.campaign_id}-${d.effect}`} className="flex items-center gap-2">
                <span className="grid size-6 place-items-center rounded-full bg-lime text-xs font-bold text-navy">{d.rank}</span>
                <span className="flex-1">
                  {d.campaign_name}: {d.effect} effect
                </span>
                <span className={`font-semibold tabular-nums ${d.contribution >= 0 ? "text-status-scale" : "text-status-stop"}`}>
                  {d.contribution >= 0 ? "+" : "−"}
                  {formatCount(Math.abs(d.contribution))}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </>
  );
}
