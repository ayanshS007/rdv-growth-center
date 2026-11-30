import "server-only";

import type { LlmToolDefinition } from "@/lib/llm/types";
import { listOwnersAndCampaigns, listTasks } from "@/lib/manage/tasks";
import { MetricsError, WOW_METRICS } from "@/lib/metrics/engine";
import { getMetrics } from "@/lib/metrics/server";

/**
 * The Copilot's tools. Every number it may quote comes from one of these:
 * the metrics layer (SQL), the tasks table, or a task proposal (which writes
 * nothing; the user creates the task by clicking Create). The dataset is the
 * one selected in the UI, never chosen by the model.
 */

const range = {
  from: { type: "string", description: "First day, YYYY-MM-DD (optional; default: start of the records)." },
  to: { type: "string", description: "Last day, YYYY-MM-DD, end of day (optional; default: end of the records). Use it for 'as of' questions." },
  campaign_id: { type: "string", description: "Optional campaign id (e.g. C02 or RDV-B3) to filter to one campaign." },
};

export const COPILOT_TOOLS: LlmToolDefinition[] = [
  { name: "get_funnel", description: "Full funnel: impressions, clicks, sessions, starts (anonymous counts), identified, registered, confirmed, attended, with conversion and drop-off; unique external visitors (walk-ins included) and visitors per day; spend and cost per attendee.", parameters: { type: "object", properties: range } },
  { name: "get_campaigns", description: "Per campaign: spend, impressions, CTR, sessions, starts, identified, registered, confirmed, attended, cost per registration, cost per attendee (or 'not modelled'), show-up rate (attended / confirmed), attended per registration, and the campaign's own plan where one exists.", parameters: { type: "object", properties: range } },
  { name: "get_targets", description: "Targets vs actuals as of the end of the range (target version in force on that date): identified, registered, unique external visitors, spend vs budget; budget pacing vs a linear plan to date.", parameters: { type: "object", properties: { from: range.from, to: range.to, campaign_id: range.campaign_id } } },
  { name: "get_projection", description: "Projection to the event's last day as of `to`, from the last 14 days: run-rate and trend for identified, registered, confirmed and spend vs target, required daily pace. After the event it returns actuals.", parameters: { type: "object", properties: { to: range.to, campaign_id: range.campaign_id, show_up_rate: { type: "number", description: "Optional assumed show-up rate (0-1) to project visitors; only if the user gives one." } } } },
  { name: "get_week_on_week", description: "The 7 days ending on `to` vs the 7 days before, per campaign and metric, with the top 3 drivers (traffic vs conversion effects) of the change in driver_metric.", parameters: { type: "object", properties: { to: range.to, campaign_id: range.campaign_id, driver_metric: { type: "string", enum: WOW_METRICS.filter((m) => m !== "ctr" && m !== "cost_per_registration"), description: "Metric whose change to explain (default registered)." } } } },
  { name: "get_bottleneck", description: "Per campaign, the funnel stage furthest below the dataset's median conversion for that stage (any stage, and per-person stages only), with numerator and denominator.", parameters: { type: "object", properties: range } },
  { name: "get_threshold_status", description: "Scale / change / stop / watch per campaign against its thresholds (team assumptions), with value, scale and stop marks and reasons.", parameters: { type: "object", properties: range } },
  { name: "list_tasks", description: "Tasks in the selected dataset (title, campaign, owner, status, priority, due date).", parameters: { type: "object", properties: { status: { type: "string", enum: ["todo", "doing", "blocked", "done"] }, campaign_id: range.campaign_id } } },
  {
    name: "propose_task",
    description: "Propose a task for the user to confirm. It writes nothing: the user sees a card and clicks Create. Never say a task was created.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        description: { type: "string" },
        campaign_id: { type: "string" },
        owner_id: { type: "string" },
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
        due_date: { type: "string", description: "YYYY-MM-DD" },
        source_insight: { type: "string", description: "The tool finding (with its numbers) that prompted the task." },
      },
      required: ["title", "source_insight"],
    },
  },
];

export interface CopilotSource {
  tool: string;
  metric?: string;
  dataset_id: string;
  from?: string;
  to?: string;
  campaign_id?: string | null;
}

export interface TaskProposal {
  title: string;
  description?: string;
  campaign_id?: string;
  owner_id?: string;
  priority?: "low" | "medium" | "high" | "urgent";
  due_date?: string;
  source_insight: string;
}

const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

export async function runCopilotTool(
  name: string,
  args: Record<string, unknown>,
  datasetId: string,
): Promise<{ output: unknown; source?: CopilotSource; proposal?: TaskProposal }> {
  const m = getMetrics();
  const q = { datasetId, from: day(args.from), to: day(args.to), campaignId: s(args.campaign_id) };
  const envelope = async (p: Promise<{ metric: string; dataset_id: string; from: string; to: string; campaign_id: string | null }>, strip?: (o: Record<string, unknown>) => void) => {
    const r = (await p) as unknown as Record<string, unknown> & { metric: string; dataset_id: string; from: string; to: string; campaign_id: string | null };
    strip?.(r);
    return { output: r, source: { tool: name, metric: r.metric, dataset_id: r.dataset_id, from: r.from, to: r.to, campaign_id: r.campaign_id } };
  };
  try {
    switch (name) {
      case "get_funnel":
        return await envelope(m.funnel(q));
      case "get_campaigns":
        return await envelope(m.campaigns(q));
      case "get_targets":
        return await envelope(m.targets(q), (r) => {
          delete (r.values as Record<string, unknown>).daily;
        });
      case "get_projection":
        return await envelope(m.projection({ ...q, from: null, showUpRate: typeof args.show_up_rate === "number" ? args.show_up_rate : null }));
      case "get_week_on_week":
        return await envelope(m.wow({ ...q, from: null, driverMetric: (s(args.driver_metric) as never) ?? "registered" }));
      case "get_bottleneck":
        return await envelope(m.bottleneck(q));
      case "get_threshold_status":
        return await envelope(m.thresholdStatus(q));
      case "list_tasks": {
        const tasks = await listTasks(datasetId, { status: s(args.status) ?? undefined, campaignId: q.campaignId ?? undefined });
        return { output: { tasks }, source: { tool: name, dataset_id: datasetId } };
      }
      case "propose_task": {
        const title = s(args.title);
        const insight = s(args.source_insight);
        if (!title || !insight) return { output: { error: "propose_task needs a title and the source_insight." } };
        const lists = await listOwnersAndCampaigns(datasetId);
        const campaignId = s(args.campaign_id);
        const ownerId = s(args.owner_id);
        const proposal: TaskProposal = {
          title,
          source_insight: insight,
          description: s(args.description) ?? undefined,
          // Only ids that exist in this dataset; anything else is dropped (the user can set it in Manage).
          campaign_id: campaignId && lists.campaigns.some((c) => c.campaign_id === campaignId) ? campaignId : undefined,
          owner_id: ownerId && lists.owners.some((o) => o.owner_id === ownerId) ? ownerId : undefined,
          priority: (["low", "medium", "high", "urgent"].includes(String(args.priority)) ? args.priority : "medium") as TaskProposal["priority"],
          due_date: day(args.due_date) ?? undefined,
        };
        return { output: { proposed: true, note: "Shown to the user as a card; created only if they click Create.", proposal }, proposal };
      }
      default:
        return { output: { error: `Unknown tool ${name}` } };
    }
  } catch (err) {
    if (err instanceof MetricsError) return { output: { error: err.message, data_cannot_answer: true } };
    throw err;
  }
}
