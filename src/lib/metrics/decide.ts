/**
 * Decide-page logic over metrics-layer results (no database access, no
 * numbers of its own): the one-line threshold reason, the budget-move
 * simulator and the RICE list. Safe on client and server.
 */
import { formatInr, formatPercent } from "@/lib/format";

import type { BottleneckValues, CampaignMetrics, ThresholdRule, ThresholdStatus } from "./engine";

// --- Threshold reason ------------------------------------------------------------------------

const isRate = (metric: string) => !metric.startsWith("cost_") && metric !== "spend_inr" && !/^(identified|registered|confirmed|attended)$/.test(metric);
export const formatMetricValue = (metric: string, v: number | null) =>
  v === null ? "–" : metric.startsWith("cost_") || metric === "spend_inr" ? formatInr(v, 2) : isRate(metric) ? formatPercent(v) : String(v);

export const METRIC_LABELS: Record<string, string> = {
  cost_per_attendee: "Cost per attendee",
  cost_per_registration: "Cost per registration",
  show_up_rate: "Show-up rate",
  ctr: "CTR",
  registration_rate: "Registration rate",
  confirmation_rate: "Confirmation rate",
};

/** One line saying why a rule has its status. */
export function thresholdReason(r: ThresholdRule): string {
  const label = METRIC_LABELS[r.metric] ?? r.metric;
  const f = (v: number | null) => formatMetricValue(r.metric, v);
  const better = r.direction === "higher_is_better" ? "at or above" : "at or below";
  const past = r.direction === "higher_is_better" ? "below" : "above";
  switch (r.status) {
    case "watch":
      return `Watch: ${r.reason ?? "too little data"}.`;
    case "scale":
      return `${label} ${f(r.value)} is ${better} the scale mark ${f(r.scale_at)}.`;
    case "stop":
      return `${label} ${f(r.value)} is ${past} the stop mark ${f(r.stop_at)}.`;
    case "change":
      return `${label} ${f(r.value)} has not reached the scale mark ${f(r.scale_at)} but is not past the stop mark ${f(r.stop_at)}.`;
    default:
      return `No status: ${r.reason ?? "no value"}.`;
  }
}

const SEVERITY: Record<ThresholdStatus, number> = { stop: 1, change: 2, watch: 3, scale: 4 };

/** The rule that decides a campaign's status (its worst rule), per campaign. */
export function decidingRules(rules: readonly ThresholdRule[]): Map<string, ThresholdRule> {
  const out = new Map<string, ThresholdRule>();
  for (const r of rules) {
    const cur = out.get(r.campaign_id);
    const sev = r.status ? SEVERITY[r.status] : 9;
    const curSev = cur?.status ? SEVERITY[cur.status] : 9;
    if (!cur || sev < curSev) out.set(r.campaign_id, r);
  }
  return out;
}

// --- Budget-move simulator -----------------------------------------------------------------------

export const BUDGET_MOVE_ASSUMPTION =
  "Assumption: each campaign's cost per attendee over the selected range holds for the money moved " +
  "(linear: no saturation, no ramp-up, same show-up). Campaigns whose spend is not modelled cannot be moved.";

export interface BudgetMove {
  fromId: string;
  toId: string;
  amountInr: number;
}

export interface BudgetMoveResult {
  ok: boolean;
  error?: string;
  attendeesLost: number;
  attendeesGained: number;
  netAttendees: number;
  fromCostPerAttendee: number | null;
  toCostPerAttendee: number | null;
  /** The amount is more than the source campaign spent in the range. */
  exceedsSourceSpend: boolean;
}

/** Projected attendees after moving amountInr from one campaign to another, at each one's cost per attendee. */
export function simulateBudgetMove(campaigns: readonly CampaignMetrics[], move: BudgetMove): BudgetMoveResult {
  const empty = { attendeesLost: 0, attendeesGained: 0, netAttendees: 0, fromCostPerAttendee: null, toCostPerAttendee: null, exceedsSourceSpend: false };
  const from = campaigns.find((c) => c.campaign_id === move.fromId);
  const to = campaigns.find((c) => c.campaign_id === move.toId);
  if (!from || !to) return { ...empty, ok: false, error: "Pick two campaigns." };
  if (from.campaign_id === to.campaign_id) return { ...empty, ok: false, error: "Pick two different campaigns." };
  if (!(move.amountInr > 0)) return { ...empty, ok: false, error: "Enter an amount above 0." };
  const cf = from.cost_per_attendee;
  const ct = to.cost_per_attendee;
  if (cf.status !== "ok" || ct.status !== "ok" || !cf.value || !ct.value) {
    const bad = cf.status !== "ok" ? from : to;
    return { ...empty, ok: false, error: `${bad.campaign_name ?? bad.campaign_id}: cost per attendee is ${bad.cost_per_attendee.reason ?? "not available"}.` };
  }
  const lost = move.amountInr / cf.value;
  const gained = move.amountInr / ct.value;
  return {
    ok: true,
    attendeesLost: lost,
    attendeesGained: gained,
    netAttendees: gained - lost,
    fromCostPerAttendee: cf.value,
    toCostPerAttendee: ct.value,
    exceedsSourceSpend: move.amountInr > from.spend_inr,
  };
}

// --- RICE ----------------------------------------------------------------------------------------

export const RICE_ASSUMPTIONS = {
  impact: "Assumption: impact from the stage's gap to the dataset median: 30% or more below = 3, 15% = 2, 5% = 1, less = 0.5.",
  confidence: "Assumption: confidence from volume: 100% with 100+ confirmed, 80% with 30+, else 50%.",
  effort: "Assumption: 1 person-week per action until the owner estimates it.",
} as const;

export interface RiceItem {
  campaignId: string;
  campaignName: string;
  action: string;
  stageLabel: string;
  /** Sourced: people at the bottleneck stage (its denominator) over the range. */
  reach: number;
  impact: number;
  confidence: number;
  effort: number;
  score: number;
  evidence: string;
}

const STAGE_ACTIONS: Record<string, string> = {
  registered: "Convert identified people to registrations (follow-up, simpler form)",
  confirmed: "Get registrations confirmed (reminders, confirmation nudge)",
  attended: "Lift show-up (reminders before the event, day-of nudges)",
};

/** One candidate action per campaign, from its worst per-person stage vs the dataset median, scored by RICE. */
export function riceList(bottleneck: BottleneckValues, campaigns: readonly CampaignMetrics[]): RiceItem[] {
  const items: RiceItem[] = [];
  for (const c of bottleneck.campaigns) {
    const b = c.per_person_bottleneck;
    if (!b || b.gap_vs_median === null || b.gap_vs_median >= 0 || !b.denominator) continue;
    const m = campaigns.find((x) => x.campaign_id === c.campaign_id);
    const gap = -b.gap_vs_median;
    const impact = gap >= 0.3 ? 3 : gap >= 0.15 ? 2 : gap >= 0.05 ? 1 : 0.5;
    const confirmed = m?.confirmed ?? 0;
    const confidence = confirmed >= 100 ? 1 : confirmed >= 30 ? 0.8 : 0.5;
    const effort = 1;
    items.push({
      campaignId: c.campaign_id,
      campaignName: c.campaign_name ?? c.campaign_id,
      action: STAGE_ACTIONS[b.stage] ?? `Improve ${b.label ?? b.stage}`,
      stageLabel: b.label ?? b.stage,
      reach: b.denominator,
      impact,
      confidence,
      effort,
      score: Math.round((b.denominator * impact * confidence) / effort),
      evidence: `${formatPercent(b.rate)} vs dataset median ${formatPercent(b.median)} (${formatPercent(b.gap_vs_median)})`,
    });
  }
  return items.sort((a, b) => b.score - a.score || a.campaignId.localeCompare(b.campaignId));
}
