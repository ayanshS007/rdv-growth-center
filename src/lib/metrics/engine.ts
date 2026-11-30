/**
 * Typed wrappers over the metrics layer: the SQL functions public.metrics_*
 * (supabase/migrations/20261130100100_metrics_layer.sql). Every page and the
 * Copilot read numbers through these, so the database does the aggregation
 * and every result can explain itself.
 *
 * Every call takes { datasetId, from?, to?, campaignId? } (dates are
 * "YYYY-MM-DD" days in the dataset's time zone; `to` is the end of that day;
 * omitted = the dataset's whole history) and returns the same envelope:
 * { metric, dataset_id, is_simulated, from, to, campaign_id, values, inputs,
 * method, notes }. `inputs` holds the raw counts behind every ratio and
 * `method` says how they were computed.
 *
 * No `server-only` import, so scripts and tests can use it with any
 * transport: `supabaseRpc(client)` for the app (see ./server.ts), or
 * `sqlRunnerRpc(runner)` for scripts that go through the Management API.
 */
import type { SqlRunner } from "@/lib/db/sql-runner";
import { sqlLiteral } from "@/lib/db/sql-runner";

// --- Query and envelope ----------------------------------------------------------------

export interface MetricsQuery {
  datasetId: string;
  /** First day of the range (inclusive); default: the dataset's history start. */
  from?: string | null;
  /** Last day of the range (inclusive, end of day); default: the dataset's history end. */
  to?: string | null;
  campaignId?: string | null;
}

export interface MetricResult<M extends string, V> {
  metric: M;
  dataset_id: string;
  is_simulated: boolean;
  from: string;
  to: string;
  campaign_id: string | null;
  values: V;
  inputs: Record<string, unknown>;
  method: string;
  notes: string[];
}

/** Why a ratio has no value. */
export type CostStatus = "ok" | "not_modelled" | "no_attendees" | "no_registrations";

export interface CostValue {
  value: number | null;
  status: CostStatus;
  /** "not modelled", "no attendees" or "no registrations" when value is null. */
  reason: string | null;
}

// --- 1. Funnel -------------------------------------------------------------------------------

export type FunnelStageName =
  | "impressions"
  | "clicks"
  | "sessions"
  | "starts"
  | "identified"
  | "registered"
  | "confirmed"
  | "attended";

/** anonymous: both counts anonymous; not_per_person: anonymous to people; per_person: people to people. */
export type RateKind = "anonymous" | "not_per_person" | "per_person";

export interface FunnelStage {
  stage: FunnelStageName;
  label: string;
  unit: "anonymous daily count" | "people";
  count: number;
  conversion_from_previous: number | null;
  drop_off_count: number | null;
  drop_off_rate: number | null;
  rate_kind: RateKind | null;
  rate_label: string | null;
}

export interface FunnelValues {
  stages: FunnelStage[];
  visitors: {
    /** Null for a campaign: total visitors and walk-ins are not attributed to campaigns. */
    unique_external_visitors: number | null;
    attributed_visitors: number;
    walk_ins: number | null;
    by_day: { date: string; unique_external_visitors: number; walk_ins: number }[];
  };
  spend_inr: number;
  unmodelled_spend_campaigns: string[];
  show_up_rate: number | null;
  /** Null when any campaign in scope has unmodelled spend (see cost_per_attendee_status). */
  cost_per_attendee: number | null;
  cost_per_attendee_status: "ok" | "not_modelled" | "no_attendees";
  /** Spend / attended over the campaigns whose spend is modelled. */
  modelled_cost_per_attendee: number | null;
}

// --- 2. Per campaign ------------------------------------------------------------------------

export interface CampaignMetrics {
  campaign_id: string;
  campaign_name: string | null;
  channel: string | null;
  kind: "bet" | "always_on" | null;
  spend_inr: number;
  spend_modelled: boolean;
  impressions: number;
  clicks: number;
  /** clicks / impressions (anonymous counts). */
  ctr: number | null;
  sessions: number;
  starts: number;
  identified: number;
  registered: number;
  confirmed: number;
  attended: number;
  cost_per_registration: CostValue;
  cost_per_attendee: CostValue;
  /** attended / confirmed. */
  show_up_rate: number | null;
  /** attended / registered. */
  attended_per_registration: number | null;
  /** registered / identified. */
  registration_rate: number | null;
  /** confirmed / registered. */
  confirmation_rate: number | null;
  /** The campaign's own plan (campaign_plans), where one exists. */
  plan: {
    planned_attendees: number | null;
    attended_vs_plan: number | null;
    planned_spend_inr: number | null;
    spend_vs_plan: number | null;
    basis: string | null;
  } | null;
}

export interface CampaignsValues {
  campaigns: CampaignMetrics[];
}

// --- 3. Targets vs actuals ---------------------------------------------------------------------

export type TargetMetric = "identified" | "registered" | "unique_external_visitors" | "spend_inr";

export interface TargetRow {
  metric: TargetMetric;
  label: string;
  actual: number;
  target: number | null;
  attainment: number | null;
  gap: number | null;
}

export interface TargetsDay {
  date: string;
  target_version: string | null;
  identified: number;
  identified_goal: number | null;
  registered: number;
  registration_goal: number | null;
  unique_external_visitors: number;
  unique_external_visitors_goal: number | null;
  spend_inr: number;
  budget_inr: number | null;
  plan_to_date_inr: number | null;
}

export interface BudgetPacing {
  spend_to_date_inr: number;
  budget_inr: number | null;
  plan_to_date_inr: number | null;
  spend_vs_plan: number | null;
  variance_inr: number | null;
  remaining_budget_inr: number | null;
  spend_vs_budget: number | null;
  plan_start: string | null;
  plan_end: string | null;
  assumption: string;
}

export interface TargetsValues {
  as_of: string;
  target_version: string | null;
  target_effective_at: string | null;
  /** Null for a campaign: targets are set for the whole dataset. */
  summary: TargetRow[] | null;
  budget_pacing: BudgetPacing;
  daily: TargetsDay[];
}

// --- 4. Projection -------------------------------------------------------------------------------

export interface ProjectionModel {
  projected: number;
  daily_rate?: number;
  slope_per_day?: number;
  intercept?: number;
  next_day_rate?: number;
}

export interface ProjectedMetric {
  metric: "identified" | "registered" | "spend_inr" | "confirmed" | "unique_external_visitors";
  label: string;
  actual_to_date?: number;
  last_days?: { days: number; from: string; to: string; total: number; daily: number[] };
  run_rate: ProjectionModel | null;
  trend: ProjectionModel | null;
  target?: number | null;
  required_daily_pace?: number | null;
  pace_vs_required?: number | null;
  run_rate_vs_target?: number | null;
  trend_vs_target?: number | null;
  confirmed_share_of_registered?: number | null;
  assumption?: string | null;
  reason?: string | null;
}

export type ProjectionValues =
  | {
      status: "projection";
      as_of: string;
      horizon: string;
      days_remaining: number;
      target_version: string | null;
      metrics: ProjectedMetric[];
    }
  | {
      status: "actual";
      horizon: string;
      actuals: {
        identified: number;
        registered: number;
        confirmed: number;
        attended: number;
        spend_inr: number;
        unique_external_visitors: number | null;
      };
    };

// --- 5. Week on week -------------------------------------------------------------------------------

export const WOW_METRICS = [
  "spend_inr",
  "impressions",
  "clicks",
  "sessions",
  "starts",
  "identified",
  "registered",
  "confirmed",
  "attended",
  "ctr",
  "cost_per_registration",
] as const;
export type WowMetric = (typeof WOW_METRICS)[number];
/** Metrics whose change can be explained by drivers (counts, not ratios). */
export type WowDriverMetric = Exclude<WowMetric, "ctr" | "cost_per_registration">;

export interface WowChange {
  previous: number | null;
  current: number | null;
  change: number | null;
  pct_change: number | null;
}

export interface WowDriver {
  rank: number;
  campaign_id: string;
  campaign_name: string | null;
  /** traffic / conversion for people metrics; campaign_change otherwise. */
  effect: "traffic" | "conversion" | "campaign_change";
  contribution: number;
  share_of_total_change: number | null;
  detail: Record<string, unknown>;
}

export interface WowValues {
  current_week: { from: string; to: string };
  previous_week: { from: string; to: string };
  driver_metric: WowDriverMetric;
  totals: Record<WowMetric, WowChange>;
  campaigns: { campaign_id: string; campaign_name: string | null; metrics: Record<WowMetric, WowChange> }[];
  top_drivers: WowDriver[];
}

// --- 6. Bottleneck ---------------------------------------------------------------------------------

export interface StageGap {
  stage: Exclude<FunnelStageName, "impressions">;
  label?: string;
  rate_kind?: RateKind;
  rate: number | null;
  median: number | null;
  gap_vs_median: number | null;
  numerator?: number;
  denominator?: number;
}

export interface BottleneckValues {
  bottleneck: (StageGap & { campaign_id: string; campaign_name: string | null }) | null;
  per_person_bottleneck: (StageGap & { campaign_id: string; campaign_name: string | null }) | null;
  campaigns: {
    campaign_id: string;
    campaign_name: string | null;
    bottleneck: StageGap | null;
    per_person_bottleneck: StageGap | null;
    stages: StageGap[];
  }[];
}

// --- 7. Threshold status ----------------------------------------------------------------------------

export type ThresholdStatus = "scale" | "change" | "stop" | "watch";

export interface ThresholdRule {
  threshold_id: number;
  campaign_id: string;
  campaign_name: string | null;
  metric: string;
  direction: "higher_is_better" | "lower_is_better";
  value: number | null;
  scale_at: number | null;
  change_at: number | null;
  stop_at: number | null;
  check_date: string | null;
  /**
   * Contiguous bands: scale at or better than scale_at, stop past stop_at, change in between;
   * watch only with fewer than 30 confirmed or before the campaign starts. Null when the metric has no value.
   */
  status: ThresholdStatus | null;
  /** Why it is watch, or why there is no value. */
  reason: string | null;
  confirmed: number | null;
  rationale: string | null;
  /** Thresholds are team assumptions, not sourced facts. */
  is_assumption: true;
}

export interface ThresholdValues {
  campaigns: { campaign_id: string; campaign_name: string | null; status: ThresholdStatus | null; metrics_evaluated: number }[];
  rules: ThresholdRule[];
}

// --- Transport ---------------------------------------------------------------------------------------

/** Calls one public.metrics_* function with named arguments and returns its JSON. */
export type MetricsRpc = (fn: MetricFunction, args: Record<string, string | number | null>) => Promise<unknown>;

export const METRIC_FUNCTIONS = [
  "metrics_funnel",
  "metrics_campaigns",
  "metrics_targets",
  "metrics_projection",
  "metrics_wow",
  "metrics_bottleneck",
  "metrics_threshold_status",
] as const;
export type MetricFunction = (typeof METRIC_FUNCTIONS)[number];

export class MetricsError extends Error {
  readonly fn: MetricFunction;
  constructor(fn: MetricFunction, message: string, options?: { cause?: unknown }) {
    super(`${fn}: ${message}`, options);
    this.name = "MetricsError";
    this.fn = fn;
  }
}

/** The structural part of a Supabase client the wrappers need. */
export interface RpcClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

/** Transport for the app: PostgREST RPC with the server-side client (see ./server.ts). */
export function supabaseRpc(client: RpcClient): MetricsRpc {
  return async (fn, args) => {
    const { data, error } = await client.rpc(fn, args);
    if (error) throw new MetricsError(fn, error.message);
    return data;
  };
}

/** The SQL one call runs: `select public.<fn>(p_name => value, ...) as result`. */
export function metricsCallSql(fn: MetricFunction, args: Record<string, string | number | null>): string {
  const named = Object.entries(args)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => {
      if (!/^p_[a-z_]+$/.test(k)) throw new Error(`bad argument name ${k}`);
      if (typeof v === "number") {
        if (!Number.isFinite(v)) throw new Error(`bad number for ${k}`);
        return `${k} => ${v}`;
      }
      return `${k} => ${sqlLiteral(String(v))}${k === "p_from" || k === "p_to" ? "::date" : ""}`;
    });
  return `select public.${fn}(${named.join(", ")}) as result`;
}

/** Transport for scripts: the same functions through a SqlRunner (Management API or DATABASE_URL). */
export function sqlRunnerRpc(runner: SqlRunner): MetricsRpc {
  return async (fn, args) => {
    const [row] = await runner.query<{ result: unknown }>(`-- metrics:${fn}\n${metricsCallSql(fn, args)}`);
    const result = row?.result;
    return typeof result === "string" ? JSON.parse(result) : result;
  };
}

// --- Wrappers -----------------------------------------------------------------------------------------

const baseArgs = (q: MetricsQuery) => ({
  p_dataset_id: q.datasetId,
  p_from: q.from ?? null,
  p_to: q.to ?? null,
  p_campaign_id: q.campaignId ?? null,
});

function checkEnvelope<M extends string, V>(fn: MetricFunction, metric: M, data: unknown): MetricResult<M, V> {
  const doc = data as Partial<MetricResult<M, V>> | null;
  if (!doc || doc.metric !== metric || typeof doc.method !== "string" || doc.values === undefined) {
    throw new MetricsError(fn, `unexpected result: ${JSON.stringify(data)?.slice(0, 200)}`);
  }
  return doc as MetricResult<M, V>;
}

export interface Metrics {
  /** 1. The full funnel with stage-to-stage conversion and drop-off, plus unique visitors (walk-ins included). */
  funnel(q: MetricsQuery): Promise<MetricResult<"funnel", FunnelValues>>;
  /** 2. Per campaign: spend, counts, CTR, cost per registration / attendee, show-up rate, plan. */
  campaigns(q: MetricsQuery): Promise<MetricResult<"campaigns", CampaignsValues>>;
  /** 3. Targets vs actuals with the target version in force on each date, and budget pacing. */
  targets(q: MetricsQuery): Promise<MetricResult<"targets", TargetsValues>>;
  /** 4. Projection to the event's last day as of `to` (run-rate and trend on the last 14 days), or actuals after it. */
  projection(q: MetricsQuery & { showUpRate?: number | null }): Promise<MetricResult<"projection", ProjectionValues>>;
  /** 5. The week ending on `to` vs the week before, per campaign and metric, with the top 3 drivers. */
  wow(q: MetricsQuery & { driverMetric?: WowDriverMetric }): Promise<MetricResult<"wow", WowValues>>;
  /** 6. Each campaign's funnel stage furthest below the dataset's median conversion for that stage. */
  bottleneck(q: MetricsQuery): Promise<MetricResult<"bottleneck", BottleneckValues>>;
  /** 7. Scale / change / stop per campaign against its thresholds (contiguous bands), watch when data is too thin. */
  thresholdStatus(q: MetricsQuery): Promise<MetricResult<"threshold_status", ThresholdValues>>;
}

export function createMetrics(rpc: MetricsRpc): Metrics {
  const call = async <M extends string, V>(fn: MetricFunction, metric: M, args: Record<string, string | number | null>) =>
    checkEnvelope<M, V>(fn, metric, await rpc(fn, args));
  return {
    funnel: (q) => call("metrics_funnel", "funnel", baseArgs(q)),
    campaigns: (q) => call("metrics_campaigns", "campaigns", baseArgs(q)),
    targets: (q) => call("metrics_targets", "targets", baseArgs(q)),
    projection: (q) => call("metrics_projection", "projection", { ...baseArgs(q), p_show_up_rate: q.showUpRate ?? null }),
    wow: (q) => call("metrics_wow", "wow", { ...baseArgs(q), p_metric: q.driverMetric ?? "registered" }),
    bottleneck: (q) => call("metrics_bottleneck", "bottleneck", baseArgs(q)),
    thresholdStatus: (q) => call("metrics_threshold_status", "threshold_status", baseArgs(q)),
  };
}
