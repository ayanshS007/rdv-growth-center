import type { CampaignOutcome, CostPerAttendee, DatasetOutcomes } from "@/lib/metrics/campaign-outcomes";
import type { DemoStory, PlanCampaign, RdvPlan } from "@config/rdv_2026_plan";

/**
 * Planned vs simulated, per campaign, and the demo-story checks. Pure: works
 * on outcomes from the database or from generated rows alike.
 */

export interface PlanReportRow {
  campaign: PlanCampaign;
  outcome: CampaignOutcome;
  plannedAttendees: number;
  /** (simulated - planned) / planned. */
  attendeesVsPlan: number;
  plannedSignUps: number;
  plannedSpendInr: number;
  /** Planned budget / planned attendees; null when spend is not modelled. */
  plannedCostPerAttendee: number | null;
  plannedShowUpRate: number;
}

export interface PlanReport {
  rows: PlanReportRow[];
  plannedTotal: number;
  simulatedTotal: number;
  walkIns: { planned: number; simulated: number };
  showUpTarget: number;
}

export function buildPlanReport(plan: RdvPlan, outcomes: DatasetOutcomes): PlanReport {
  const byId = new Map(outcomes.campaigns.map((o) => [o.campaignId, o]));
  const rows = plan.campaigns.map((campaign): PlanReportRow => {
    const outcome = byId.get(campaign.id);
    if (!outcome) throw new Error(`No outcome for campaign ${campaign.id}`);
    return {
      campaign,
      outcome,
      plannedAttendees: campaign.plannedAttendees,
      attendeesVsPlan: (outcome.attendees - campaign.plannedAttendees) / campaign.plannedAttendees,
      plannedSignUps: campaign.plannedSignUps,
      plannedSpendInr: campaign.plannedBudgetInr,
      plannedCostPerAttendee: campaign.spendModelled ? campaign.plannedBudgetInr / campaign.plannedAttendees : null,
      plannedShowUpRate: plan.funnel.showUpRate,
    };
  });
  return {
    rows,
    plannedTotal: plan.referenceLines.stretch,
    simulatedTotal: outcomes.attendees,
    walkIns: { planned: plan.walkIns.plannedAttendees, simulated: outcomes.unattributedAttendees },
    showUpTarget: plan.funnel.showUpRate,
  };
}

// --- Demo stories --------------------------------------------------------------------------

export interface StoryCheck {
  id: string;
  title: string;
  pass: boolean;
  detail: string;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

export function checkDemoStories(plan: RdvPlan, outcomes: DatasetOutcomes): StoryCheck[] {
  const report = buildPlanReport(plan, outcomes);
  const row = (id: string) => {
    const r = report.rows.find((x) => x.campaign.id === id);
    if (!r) throw new Error(`Demo story names unknown campaign ${id}`);
    return r;
  };
  const cost = (r: PlanReportRow) => (r.outcome.costPerAttendee.status === "ok" ? r.outcome.costPerAttendee.value : null);

  return plan.demoStories.map((story: DemoStory): StoryCheck => {
    const base = { id: story.id, title: story.title };
    switch (story.kind) {
      case "show_up_gap": {
        const r = row(story.campaignId);
        const signUpGap = (r.outcome.registrants - r.plannedSignUps) / r.plannedSignUps;
        const showUp = r.outcome.attendeesPerRegistrant ?? 0;
        const pass =
          Math.abs(signUpGap) <= story.signUpsWithinShareOfPlan &&
          showUp >= story.showUpRange[0] &&
          showUp <= story.showUpRange[1];
        return {
          ...base,
          pass,
          detail:
            `sign-ups ${formatCount(r.outcome.registrants)} vs plan ${formatCount(r.plannedSignUps)} (${formatSignedPercent(signUpGap)}); ` +
            `attended per sign-up (the deck's show-up) ${formatPercent(showUp)} vs ${formatPercent(story.targetShowUpRate)} target`,
        };
      }
      case "cost_outlier": {
        const r = row(story.campaignId);
        const peers = report.rows
          .filter((x) => x.campaign.kind === "bet" && x.campaign.id !== story.campaignId)
          .map(cost)
          .filter((x): x is number => x !== null);
        const own = cost(r);
        const peerMedian = peers.length ? median(peers) : null;
        const multiple = own !== null && peerMedian ? own / peerMedian : null;
        return {
          ...base,
          pass: multiple !== null && multiple >= story.minMultipleOfPeerMedian,
          detail:
            `cost per attendee ${formatInr(own)} vs median of the other bets ${formatInr(peerMedian)} ` +
            `(${multiple === null ? "n/a" : `${multiple.toFixed(1)}x`}; planned ${formatInr(r.plannedCostPerAttendee)})`,
        };
      }
      case "beats_target": {
        const r = row(story.campaignId);
        return {
          ...base,
          pass: r.attendeesVsPlan >= story.overPlanRange[0] && r.attendeesVsPlan <= story.overPlanRange[1],
          detail: `attendees ${formatCount(r.outcome.attendees)} vs plan ${formatCount(r.plannedAttendees)} (${formatSignedPercent(r.attendeesVsPlan)})`,
        };
      }
      case "on_plan": {
        const rs = story.campaignIds.map(row);
        return {
          ...base,
          pass: rs.every((r) => Math.abs(r.attendeesVsPlan) <= story.withinShareOfPlan),
          detail: rs
            .map((r) => `${r.campaign.name} ${formatCount(r.outcome.attendees)} vs ${formatCount(r.plannedAttendees)} (${formatSignedPercent(r.attendeesVsPlan)})`)
            .join("; "),
        };
      }
      case "total_below_ceiling":
        return {
          ...base,
          pass: outcomes.attendees < story.ceiling,
          detail: `total attendees ${formatCount(outcomes.attendees)} vs ceiling ${formatCount(story.ceiling)} (stretch ${formatCount(plan.referenceLines.stretch)})`,
        };
    }
  });
}

// --- Formatting (Indian number format) -----------------------------------------------------------

export const formatCount = (n: number) => n.toLocaleString("en-IN");
export const formatInr = (n: number | null, digits = 1) =>
  n === null ? "n/a" : `Rs ${n.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
export const formatPercent = (x: number) => `${(x * 100).toFixed(1)}%`;
export const formatSignedPercent = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;

export function formatCostPerAttendee(cost: CostPerAttendee): string {
  if (cost.status === "not_modelled") return "not modelled";
  if (cost.status === "no_attendees") return "no attendees";
  return formatInr(cost.value);
}

const header = (report: PlanReport) => [
  "Campaign",
  "Planned adds",
  "Simulated",
  "vs plan",
  "Planned spend",
  "Simulated spend",
  "Planned cost/attendee",
  "Simulated cost/attendee",
  `Attended per sign-up (deck show-up, target ${formatPercent(report.showUpTarget)})`,
];

function reportCells(report: PlanReport): string[][] {
  const lines = report.rows.map((r) => [
    `${r.campaign.id} ${r.campaign.name}`,
    formatCount(r.plannedAttendees),
    formatCount(r.outcome.attendees),
    formatSignedPercent(r.attendeesVsPlan),
    r.campaign.spendModelled ? formatInr(r.plannedSpendInr, 0) : "not modelled",
    r.campaign.spendModelled ? formatInr(r.outcome.spendInr, 0) : "not modelled",
    r.plannedCostPerAttendee === null ? "not modelled" : formatInr(r.plannedCostPerAttendee),
    formatCostPerAttendee(r.outcome.costPerAttendee),
    r.outcome.attendeesPerRegistrant === null ? "n/a" : formatPercent(r.outcome.attendeesPerRegistrant),
  ]);
  const totalVsPlan = (report.simulatedTotal - report.plannedTotal) / report.plannedTotal;
  lines.push([
    "Walk-ins (no campaign)",
    formatCount(report.walkIns.planned),
    formatCount(report.walkIns.simulated),
    formatSignedPercent((report.walkIns.simulated - report.walkIns.planned) / report.walkIns.planned),
    "", "", "", "", "",
  ]);
  lines.push([
    "Total attendees",
    formatCount(report.plannedTotal),
    formatCount(report.simulatedTotal),
    formatSignedPercent(totalVsPlan),
    "", "", "", "", "",
  ]);
  return lines;
}

export function formatReportTable(report: PlanReport, style: "console" | "markdown"): string {
  const cells = reportCells(report);
  const HEADER = header(report);
  if (style === "markdown") {
    const row = (cs: string[]) => `| ${cs.join(" | ")} |`;
    return [row(HEADER), row(HEADER.map((_, i) => (i === 0 ? "---" : "---:"))), ...cells.map(row)].join("\n");
  }
  const widths = HEADER.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i].length)));
  const line = (cs: string[]) => cs.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  ");
  return [line(HEADER), line(widths.map((w) => "-".repeat(w))), ...cells.map(line)].join("\n");
}
