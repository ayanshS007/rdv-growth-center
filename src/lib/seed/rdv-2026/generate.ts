/**
 * Turns the RDV 2026 plan (config/rdv_2026_plan.ts) into rows for every
 * source table, plus the seeded thresholds, for dataset rdv_2026_plan.
 *
 * - Pure and deterministic: the same plan and vocabulary give the same rows
 *   (a fixed-seed RNG, with one stream per part of the simulation).
 * - Every planning number comes from the plan. Enum-like values come from the
 *   campusfest_2025 vocabulary, so the metrics layer reads both datasets alike.
 * - Totals are exact (sign-ups, attendees, spend per campaign come from the
 *   plan's outcome knobs); the noise is in how they spread over days and hours.
 *
 * No `server-only` import: scripts and tests use this.
 */
import { type DbRow, type DbValue, SOURCE_TABLES, type SourceTable } from "@/lib/import/attendee-workbook";
import { addDays, allocateByWeight } from "@/lib/seed/allocate";
import { type Rng, createRng, deriveSeed } from "@/lib/seed/random";
import { type EnumKey, type Vocabulary, requireValue } from "@/lib/seed/vocabulary";
import type { PlanCampaign, RdvPlan } from "@config/rdv_2026_plan";

export interface GeneratedTable {
  table: SourceTable;
  rows: DbRow[];
}

export interface GeneratedDataset {
  datasetId: string;
  /** Source tables in load order (as SOURCE_TABLES), each sorted by its key. */
  tables: GeneratedTable[];
  /** Threshold rows without id/created_at/updated_at (the database fills those). */
  thresholds: DbRow[];
  /** One campaign_plans row per campaign (planned figures and whether spend is modelled), without timestamps. */
  campaignPlans: DbRow[];
}

// --- Time (IST, whole seconds) ------------------------------------------------------------

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const IST_OFFSET_MS = 330 * MINUTE_MS;

const pad = (n: number, width = 2) => String(n).padStart(width, "0");
const istMidnight = (date: string) => Date.parse(`${date}T00:00:00+05:30`);
const wholeSecond = (ms: number) => Math.floor(ms / SECOND_MS) * SECOND_MS;

function toIst(ms: number): string {
  const d = new Date(wholeSecond(ms) + IST_OFFSET_MS);
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+05:30`
  );
}
const istDate = (ms: number) => toIst(ms).slice(0, 10);
const dayOfWeek = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const hourOf = (time: string) => Number(time.slice(0, 2));
const timeOfDayMs = (time: string) => {
  const [h, m, s] = time.split(":").map(Number);
  return h * HOUR_MS + m * MINUTE_MS + s * SECOND_MS;
};

function dayRange(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

/**
 * A time on `date`, inside [fromMs, toMs), with hours weighted by
 * `hourWeights` (index 0 = `firstHour`).
 */
function sampleTime(
  rng: Rng,
  date: string,
  hourWeights: readonly number[],
  firstHour: number,
  fromMs: number,
  toMs: number,
): number {
  const midnight = istMidnight(date);
  const lo = Math.max(fromMs, midnight);
  const hi = Math.min(toMs, midnight + DAY_MS);
  if (hi - lo < SECOND_MS) throw new Error(`no time left on ${date} between ${toIst(lo)} and ${toIst(hi)}`);
  const overlap = (h: number) => {
    const s = midnight + (firstHour + h) * HOUR_MS;
    return [Math.max(s, lo), Math.min(s + HOUR_MS, hi)] as const;
  };
  const weights = hourWeights.map((w, h) => {
    const [s, e] = overlap(h);
    return e > s ? w * ((e - s) / HOUR_MS) : 0;
  });
  const [s, e] = weights.some((w) => w > 0) ? overlap(rng.weightedIndex(weights)) : [lo, hi];
  return Math.min(wholeSecond(rng.uniform(Math.ceil(s / SECOND_MS) * SECOND_MS, e)), hi - SECOND_MS);
}

// --- Rows ----------------------------------------------------------------------------------

const SPECS = new Map(SOURCE_TABLES.map((s) => [s.table, s]));

function makeRow(table: SourceTable, datasetId: string, values: Record<string, DbValue>): DbRow {
  const spec = SPECS.get(table)!;
  const row: DbRow = { dataset_id: datasetId, is_simulated: true };
  for (const column of Object.keys(spec.columns)) {
    if (!(column in values)) throw new Error(`${table}: missing column ${column}`);
    row[column] = values[column];
  }
  const extra = Object.keys(values).filter((c) => !(c in spec.columns));
  if (extra.length) throw new Error(`${table}: unknown column(s) ${extra.join(", ")}`);
  return row;
}

const idWidth = (count: number, min: number) => Math.max(min, String(count).length);
const round2 = (x: number) => Math.round(x * 100) / 100;
/** When a status history would run past its cutoff, it is squeezed into this share of the time available. */
const STATUS_SPAN_USED = 0.95;
const percent = (x: number) => `${Math.round(x * 100)}%`;
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// --- Simulation types --------------------------------------------------------------------------

type PersonKind = "external_registrant" | "internal_registrant" | "lead" | "walk_in" | "staff" | "test";

interface CheckinDraft {
  ms: number;
  result: string;
  verification: string;
  source: string;
}

interface Person {
  ordinal: number;
  kind: PersonKind;
  name: string;
  campaign: PlanCampaign | null;
  firstSeenMs: number;
  personId?: string;
  // Registrants only.
  registeredMs?: number;
  registrationId?: string;
  attends?: boolean;
  checkins: CheckinDraft[];
}

interface CampaignRun {
  campaign: PlanCampaign;
  startMs: number;
  endMs: number;
  days: string[];
  weights: number[];
  simSignUps: number;
  simAttendees: number;
  spendInr: number;
}

/** Display text for each identified action, naming the event. */
const interactionDetails = (event: string) => ({
  page_visit: `Viewed the ${event} page after identifying themselves.`,
  brochure_download: `Downloaded the ${event} programme to review events and passes.`,
  registration_start: `Opened the ${event} registration form and began the details step.`,
  registration_start_incomplete: "Started registration details. No completed registration is recorded.",
  event_question_submitted: "Asked about passes and the event programme.",
  nurture_email_sent: `Sent the ${event} programme and a registration reminder.`,
  nurture_email_opened: `Opened the ${event} reminder email.`,
  nurture_email_clicked: "Clicked the registration link in the reminder email.",
  opted_out: `Opted out of ${event} reminder emails. Registration status is a separate record.`,
});

// --- Generator -------------------------------------------------------------------------------

export function generateRdvPlan(plan: RdvPlan, vocabulary: Vocabulary): GeneratedDataset {
  const ds = plan.datasetId;
  const sim = plan.simulation;
  const timing = sim.timing;
  const v = (key: EnumKey, value: string) => requireValue(vocabulary, key, value);
  const stream = (label: string) => createRng(deriveSeed(sim.randomSeed, label));

  if (vocabulary.firstNames.length === 0 || vocabulary.lastNames.length === 0) {
    throw new Error("The vocabulary has no display names to draw from");
  }

  // Enum values (all must exist in campusfest_2025).
  const PT = { external: v("person_type", "external"), internal: v("person_type", "internal"), staff: v("person_type", "staff"), test: v("person_type", "test") };
  const FTS = {
    campaign: v("first_touch_source", "campaign"),
    internal: v("first_touch_source", "internal_registration"),
    walkIn: v("first_touch_source", "walk_in"),
    access: v("first_touch_source", "event_access"),
  };
  const RESULT = { admitted: v("result", "admitted"), denied: v("result", "denied"), pending: v("result", "pending") };
  const VER = { verified: v("verification", "verified"), unverified: v("verification", "unverified") };
  const SRC = { scanner: v("source", "scanner"), manual: v("source", "manual") };
  for (const c of plan.campaigns) {
    v("channel", c.channel);
    v("platform", c.platform);
  }
  const ledgerPlatform = v("platform", sim.ledgerAdjustmentPlatform);

  const owners = new Map<string, string>(plan.owners.map((o) => [o.id, o.name]));
  const ownerName = (id: string) => {
    const name = owners.get(id);
    if (!name) throw new Error(`Unknown owner ${id}`);
    return name;
  };
  const campaignsById = new Map(plan.campaigns.map((c) => [c.id, c]));

  // Calendar.
  const festDays = dayRange(plan.event.startDate, plan.event.endDate);
  const festDaySet = new Set(festDays);
  const festStartMidnight = istMidnight(plan.event.startDate);
  const festClosesMs = Date.parse(plan.event.endsAt);
  const gateOpenMs = (date: string) => istMidnight(date) + timeOfDayMs(plan.event.gateOpens);
  const gateCloseMs = (date: string) => istMidnight(date) + timeOfDayMs(plan.event.gateCloses);
  const gateOpenHour = hourOf(plan.event.gateOpens);
  if (sim.checkInHourWeights.length !== hourOf(plan.event.gateCloses) - gateOpenHour) {
    throw new Error("checkInHourWeights must have one weight per gate hour");
  }
  const historyEndMs = istMidnight(addDays(plan.event.historyEnd, 1)) - SECOND_MS;

  // --- Campaign runs: windows, daily shape, outcome totals ---------------------------------

  const shapeRng = stream("daily-shape");
  const runs: CampaignRun[] = plan.campaigns.map((campaign) => {
    const startMs = Date.parse(campaign.plannedStartAt);
    const endMs = Math.min(Date.parse(campaign.plannedEndAt), festClosesMs);
    const days = dayRange(istDate(startMs), istDate(endMs));
    const shape = sim.dailyShape;
    const weights = days.map((d, i) => {
      const ramp = Math.min(1, (i + 1) / shape.rampDays);
      const daysToFest = Math.round((festStartMidnight - istMidnight(d)) / DAY_MS);
      const push = daysToFest >= 1 && daysToFest <= shape.finalPushDays ? shape.finalPushFactor : 1;
      const fest = festDaySet.has(d) ? campaign.simulation.festDayFactor : 1;
      return ramp * shape.weekdayFactors[dayOfWeek(d)] * push * fest * shapeRng.logNormal(shape.noiseSigma);
    });
    const simSignUps = Math.round(campaign.plannedSignUps * campaign.simulation.signUpFactor);
    const simAttendees = Math.round(simSignUps * campaign.simulation.showUpRate);
    const spendInr = campaign.spendModelled
      ? Math.round(campaign.plannedBudgetInr * campaign.simulation.spendFactor)
      : 0;
    return { campaign, startMs, endMs, days, weights, simSignUps, simAttendees, spendInr };
  });
  const runsById = new Map(runs.map((r) => [r.campaign.id, r]));

  const nameRng = stream("names");
  const drawName = () => `${nameRng.pick(vocabulary.firstNames)} ${nameRng.pick(vocabulary.lastNames)}`;
  let ordinal = 0;
  const people: Person[] = [];

  /** A sign-up time on day i of a run; on fest days, early enough to still attend. */
  const signUpTime = (rng: Rng, run: CampaignRun, day: string) => {
    const cutoff = festDaySet.has(day)
      ? istMidnight(day) + sim.festDayRegistrationCutoffHour * HOUR_MS
      : Number.POSITIVE_INFINITY;
    return sampleTime(rng, day, sim.registrationHourWeights, 0, run.startMs, Math.min(run.endMs, cutoff));
  };

  const firstSeenBefore = (rng: Rng, run: CampaignRun, ms: number) => {
    const leadDays = Math.min(sim.leadTimeDays.max, rng.exponential(sim.leadTimeDays.mean));
    return Math.min(ms, Math.max(run.startMs, wholeSecond(ms - leadDays * DAY_MS)));
  };

  // --- Registrants -------------------------------------------------------------------------

  const regRng = stream("registrants");
  const addRegistrants = (run: CampaignRun, count: number, attendees: number, kind: PersonKind) => {
    const perDay = allocateByWeight(count, run.weights);
    const added: Person[] = [];
    run.days.forEach((day, i) => {
      for (let k = 0; k < perDay[i]; k++) {
        const registeredMs = signUpTime(regRng, run, day);
        added.push({
          ordinal: ordinal++,
          kind,
          name: drawName(),
          campaign: run.campaign,
          firstSeenMs: firstSeenBefore(regRng, run, registeredMs),
          registeredMs,
          checkins: [],
        });
      }
    });
    // Which registrants attend: a seeded random subset of exactly `attendees`.
    regRng.shuffle(added).forEach((p, i) => (p.attends = i < attendees));
    people.push(...added);
  };

  for (const run of runs) addRegistrants(run, run.simSignUps, run.simAttendees, "external_registrant");
  const internalRun = runsById.get(sim.internalPeople.campaignId);
  if (!internalRun) throw new Error(`internalPeople.campaignId ${sim.internalPeople.campaignId} is not a campaign`);
  addRegistrants(
    internalRun,
    sim.internalPeople.count,
    Math.round(sim.internalPeople.count * sim.internalPeople.showUpRate),
    "internal_registrant",
  );
  const registrants = people.filter((p) => p.registeredMs !== undefined);
  const externalRegistrants = registrants.filter((p) => p.kind === "external_registrant");

  // --- Unregistered leads ----------------------------------------------------------------------

  const leadRng = stream("leads");
  const leadTotal = Math.round(externalRegistrants.length * sim.unregisteredLeadsPerRegistrant);
  const leadsPerRun = allocateByWeight(
    leadTotal,
    runs.map((r) => r.simSignUps),
  );
  runs.forEach((run, r) => {
    const perDay = allocateByWeight(leadsPerRun[r], run.weights);
    run.days.forEach((day, i) => {
      for (let k = 0; k < perDay[i]; k++) {
        people.push({
          ordinal: ordinal++,
          kind: "lead",
          name: drawName(),
          campaign: run.campaign,
          firstSeenMs: signUpTime(leadRng, run, day),
          checkins: [],
        });
      }
    });
  });

  // --- Check-ins -------------------------------------------------------------------------------

  const gateRng = stream("gate");
  const evening = (p: Person) => p.campaign?.simulation.eveningCheckIns === true;

  /** An entry time on a fest day, after `afterMs`. */
  const entryTime = (rng: Rng, day: string, eveningOnly: boolean, afterMs: number) => {
    const from = Math.max(gateOpenMs(day), afterMs, eveningOnly ? istMidnight(day) + sim.eveningStartHour * HOUR_MS : 0);
    return eveningOnly
      ? sampleTime(rng, day, sim.eveningCheckInHourWeights, sim.eveningStartHour, from, gateCloseMs(day))
      : sampleTime(rng, day, sim.checkInHourWeights, gateOpenHour, from, gateCloseMs(day));
  };

  /** k distinct fest days from `eligible`, weighted by festDayWeights, in date order. */
  const pickDays = (rng: Rng, eligible: string[], k: number) => {
    const pool = [...eligible];
    const chosen: string[] = [];
    while (chosen.length < k && pool.length > 0) {
      const i = rng.weightedIndex(pool.map((d) => sim.festDayWeights[festDays.indexOf(d)]));
      chosen.push(pool.splice(i, 1)[0]);
    }
    return chosen.sort();
  };
  const daysAttended = (rng: Rng) => 1 + rng.weightedIndex(sim.daysAttendedWeights);

  for (const p of registrants) {
    const regDay = istDate(p.registeredMs!);
    const eligible = festDays.filter((d) => d >= regDay);
    if (p.attends) {
      const days = pickDays(gateRng, eligible, Math.min(eligible.length, daysAttended(gateRng)));
      for (const day of days) {
        const after = day === regDay ? p.registeredMs! + gateRng.uniform(...timing.sameDayEntryAfterSignUpMinutes) * MINUTE_MS : 0;
        const ms = entryTime(gateRng, day, evening(p), after);
        const source = gateRng.chance(sim.manualCheckInShare) ? SRC.manual : SRC.scanner;
        p.checkins.push({ ms, result: RESULT.admitted, verification: VER.verified, source });
      }
      if (p.checkins.length === 0) throw new Error(`attendee ${p.ordinal} has no fest day to attend`);
      if (gateRng.chance(sim.failedAttempts.pendingBeforeAdmitShare)) {
        const first = p.checkins[0].ms;
        const room = Math.max(SECOND_MS, first - gateOpenMs(istDate(first)));
        const before = Math.min(room, gateRng.uniform(...timing.pendingScanBeforeAdmitMinutes) * MINUTE_MS);
        p.checkins.unshift({ ms: wholeSecond(first - before), result: RESULT.pending, verification: VER.unverified, source: SRC.scanner });
      }
    } else {
      const u = gateRng.next();
      const { deniedShareOfNoShows: denied, pendingShareOfNoShows: pending } = sim.failedAttempts;
      if (u < denied + pending) {
        const [day] = pickDays(gateRng, eligible, 1);
        const after = day === regDay ? p.registeredMs! + gateRng.uniform(...timing.sameDayEntryAfterSignUpMinutes) * MINUTE_MS : 0;
        const ms = entryTime(gateRng, day, evening(p), after);
        p.checkins.push(
          u < denied
            ? { ms, result: RESULT.denied, verification: VER.verified, source: SRC.scanner }
            : { ms, result: RESULT.pending, verification: VER.unverified, source: SRC.scanner },
        );
      }
    }
  }

  // Gate-only identities: walk-ins (attendees without a registration), staff and test scans.
  const addGateOnly = (kind: PersonKind, count: number, multiDay: boolean, source: string) => {
    for (let n = 0; n < count; n++) {
      const days = pickDays(gateRng, festDays, multiDay ? daysAttended(gateRng) : 1);
      const checkins = days.map((day) => ({
        ms: entryTime(gateRng, day, false, 0),
        result: RESULT.admitted,
        verification: VER.verified,
        source,
      }));
      people.push({ ordinal: ordinal++, kind, name: drawName(), campaign: null, firstSeenMs: checkins[0].ms, checkins });
    }
  };
  addGateOnly("walk_in", Math.round(plan.walkIns.plannedAttendees * plan.walkIns.signUpFactor), true, SRC.manual);
  addGateOnly("staff", sim.staffPeople, true, SRC.scanner);
  addGateOnly("test", sim.testPeople, false, SRC.scanner);

  // --- IDs -------------------------------------------------------------------------------------

  const byTime = (key: (p: Person) => number) => (a: Person, b: Person) => key(a) - key(b) || a.ordinal - b.ordinal;
  const assignIds = (kind: PersonKind, prefix: string, key: (p: Person) => number) => {
    const group = people.filter((p) => p.kind === kind).sort(byTime(key));
    const width = idWidth(group.length, 4);
    group.forEach((p, i) => (p.personId = `${prefix}${pad(i + 1, width)}`));
  };
  assignIds("external_registrant", "E", (p) => p.registeredMs!);
  assignIds("internal_registrant", "N", (p) => p.registeredMs!);
  assignIds("lead", "L", (p) => p.firstSeenMs);
  assignIds("walk_in", "W", (p) => p.firstSeenMs);
  assignIds("staff", "S", (p) => p.firstSeenMs);
  assignIds("test", "X", (p) => p.firstSeenMs);
  const regsInOrder = [...registrants].sort(byTime((p) => p.registeredMs!));
  const regWidth = idWidth(regsInOrder.length, 4);
  regsInOrder.forEach((p, i) => (p.registrationId = `R${pad(i + 1, regWidth)}`));

  const byKey = (key: string) => (a: DbRow, b: DbRow) => compareText(String(a[key]), String(b[key]));

  const campaignCols = (c: PlanCampaign | null) => ({
    campaign_id: c?.id ?? null,
    campaign_name: c?.name ?? null,
  });
  const ownerOf = (p: Person) => {
    if (p.campaign) return p.campaign.ownerId;
    return plan.walkIns.ownerId; // gate identities belong to the walk-in (gate) owner
  };

  // --- event, targets, owners, campaigns -------------------------------------------------------

  const event = [
    makeRow("event", ds, {
      event_name: plan.event.name,
      history_start: plan.event.historyStart,
      history_end: plan.event.historyEnd,
      event_starts_at: plan.event.startsAt,
      event_ends_at: plan.event.endsAt,
      timezone: plan.event.timezone,
      currency: plan.event.currency,
      fictional: plan.event.fictional,
    }),
  ];

  const targets = [
    makeRow("targets", ds, {
      effective_at: plan.targets.effectiveAt,
      identified_external_people_goal: plan.targets.identifiedExternalPeopleGoal,
      registration_goal: plan.targets.registrationGoal,
      unique_external_visitors_goal: plan.targets.uniqueExternalVisitorsGoal,
      marketing_budget_inr: plan.targets.marketingBudgetInr,
      target_version: plan.targets.targetVersion,
    }),
  ];

  const ownerRows = plan.owners
    .map((o) => makeRow("owners", ds, { owner_id: o.id, owner_name: o.name }))
    .sort(byKey("owner_id"));

  const campaignRows = plan.campaigns
    .map((c) =>
      makeRow("campaigns", ds, {
        campaign_name: c.name,
        channel: c.channel,
        target_audience: c.venue ? `${c.audience} (venue: ${c.venue})` : c.audience,
        objective:
          `${c.objective}.` +
          (c.kpi ? ` KPI: ${c.kpi}.` : "") +
          (c.spendModelled ? "" : " Spend is existing RDV spend that is not modelled, recorded as 0."),
        owner_name: ownerName(c.ownerId),
        created_at: plan.campaignRecordsCreatedAt,
        planned_start_at: c.plannedStartAt,
        planned_end_at: c.plannedEndAt,
        campaign_id: c.id,
        owner_id: c.ownerId,
      }),
    )
    .sort(byKey("campaign_id"));

  // --- people ----------------------------------------------------------------------------------

  const personTypeOf: Record<PersonKind, string> = {
    external_registrant: PT.external,
    lead: PT.external,
    walk_in: PT.external,
    internal_registrant: PT.internal,
    staff: PT.staff,
    test: PT.test,
  };
  const firstTouchOf: Record<PersonKind, string> = {
    external_registrant: FTS.campaign,
    lead: FTS.campaign,
    walk_in: FTS.walkIn,
    internal_registrant: FTS.internal,
    staff: FTS.access,
    test: FTS.access,
  };
  const peopleRows = people
    .map((p) =>
      makeRow("people", ds, {
        person_name: p.name,
        person_type: personTypeOf[p.kind],
        first_seen_at: toIst(p.firstSeenMs),
        first_touch_source: firstTouchOf[p.kind],
        first_campaign_name: p.campaign?.name ?? null,
        owner_name: ownerName(ownerOf(p)),
        person_id: p.personId!,
        first_campaign_id: p.campaign?.id ?? null,
        owner_id: ownerOf(p),
      }),
    )
    .sort(byKey("person_id"));

  // --- registrations and status history --------------------------------------------------------

  const registrationRows = registrants
    .map((p) =>
      makeRow("registrations", ds, {
        person_name: p.name,
        ...campaignCols(p.campaign),
        owner_name: ownerName(ownerOf(p)),
        registered_at: toIst(p.registeredMs!),
        registration_id: p.registrationId!,
        person_id: p.personId!,
        owner_id: ownerOf(p),
      }),
    )
    .sort(byKey("registration_id"));

  const statusRng = stream("status-history");
  const delayKey = (from: string, to: string): keyof typeof sim.statusDelayHours => {
    if (from === "interested" && to === "confirmed") return "confirmed";
    if (from === "interested" && to === "waitlisted") return "waitlisted";
    if (from === "confirmed" && to === "cancelled") return "cancelled";
    if (from === "cancelled" && to === "confirmed") return "reconfirmed";
    if (from === "waitlisted" && to === "confirmed") return "confirmedFromWaitlist";
    throw new Error(`No status delay for ${from} -> ${to}`);
  };
  interface HistoryDraft {
    ms: number;
    step: number;
    person: Person;
    status: string;
  }
  const historyDrafts: HistoryDraft[] = [];
  for (const p of regsInOrder) {
    const options = p.attends ? sim.statusPaths.attendee : sim.statusPaths.noShow;
    const path = options[statusRng.weightedIndex(options.map((o) => o.weight))].path.map((s) => v("status", s));
    const firstAdmission = p.checkins.find((c) => c.result === RESULT.admitted);
    const cutoff = (p.attends ? firstAdmission!.ms : festClosesMs) - timing.lastStatusBeforeEntryMinutes * MINUTE_MS;
    const offsets = [0];
    for (let i = 1; i < path.length; i++) {
      const [lo, hi] = sim.statusDelayHours[delayKey(path[i - 1], path[i])];
      offsets.push(offsets[i - 1] + statusRng.uniform(lo, hi) * HOUR_MS);
    }
    const span = cutoff - p.registeredMs!;
    const room = span * STATUS_SPAN_USED;
    const scale = offsets.at(-1)! > room ? room / offsets.at(-1)! : 1;
    let previous = Number.NEGATIVE_INFINITY;
    path.forEach((status, step) => {
      const ms = Math.max(previous + SECOND_MS, wholeSecond(p.registeredMs! + offsets[step] * scale));
      if (ms > cutoff) throw new Error(`status history for ${p.registrationId} does not fit before ${toIst(cutoff)}`);
      historyDrafts.push({ ms, step, person: p, status });
      previous = ms;
    });
  }
  historyDrafts.sort((a, b) => a.ms - b.ms || compareText(a.person.registrationId!, b.person.registrationId!) || a.step - b.step);
  const historyWidth = idWidth(historyDrafts.length, 6);
  const historyRows = historyDrafts.map((h, i) =>
    makeRow("registration_history", ds, {
      person_name: h.person.name,
      ...campaignCols(h.person.campaign),
      owner_name: ownerName(ownerOf(h.person)),
      effective_at: toIst(h.ms),
      status: h.status,
      history_id: `RH${pad(i + 1, historyWidth)}`,
      registration_id: h.person.registrationId!,
      person_id: h.person.personId!,
      owner_id: ownerOf(h.person),
    }),
  );

  // --- check-ins -------------------------------------------------------------------------------

  const checkinDrafts = people.flatMap((p) => p.checkins.map((c, n) => ({ ...c, person: p, n })));
  checkinDrafts.sort((a, b) => a.ms - b.ms || compareText(a.person.personId!, b.person.personId!) || a.n - b.n);
  const checkinWidth = idWidth(checkinDrafts.length, 6);
  const checkinRows = checkinDrafts.map((c, i) =>
    makeRow("checkins", ds, {
      person_name: c.person.name,
      ...campaignCols(c.person.campaign),
      owner_name: ownerName(ownerOf(c.person)),
      occurred_at: toIst(c.ms),
      result: c.result,
      verification: c.verification,
      source: c.source,
      event_id: `CHK${pad(i + 1, checkinWidth)}`,
      person_id: c.person.personId!,
      registration_id: c.person.registrationId ?? null,
      owner_id: ownerOf(c.person),
    }),
  );

  // --- interactions (light) --------------------------------------------------------------------

  const ixRng = stream("interactions");
  interface InteractionDraft {
    ms: number;
    n: number;
    person: Person;
    eventType: string;
    detail: string;
  }
  const ixDrafts: InteractionDraft[] = [];
  const details = interactionDetails(plan.event.name);
  const addIx = (p: Person, ms: number, type: keyof typeof details, eventType: string) => {
    if (ms > Math.min(festClosesMs, historyEndMs)) return;
    ixDrafts.push({ ms: wholeSecond(ms), n: ixDrafts.length, person: p, eventType: v("event_type", eventType), detail: details[type] });
  };
  const delay = timing.leadActionDelayHours;
  const hours = (range: readonly [number, number]) => ixRng.uniform(range[0], range[1]) * HOUR_MS;
  const ixLead = sim.interactions.lead;
  const ixReg = sim.interactions.registrant;
  for (const p of people) {
    if (p.kind === "external_registrant") {
      if (ixRng.chance(ixReg.pageVisit)) addIx(p, p.firstSeenMs, "page_visit", "page_visit");
      if (ixRng.chance(ixReg.registrationStart)) {
        const ms = Math.max(p.firstSeenMs, p.registeredMs! - ixRng.uniform(...timing.registrationStartBeforeSignUpMinutes) * MINUTE_MS);
        addIx(p, ms, "registration_start", "registration_start");
      }
    } else if (p.kind === "lead") {
      const seen = p.firstSeenMs;
      addIx(p, seen, "page_visit", "page_visit");
      if (ixRng.chance(ixLead.brochureDownload)) addIx(p, seen + hours(delay.brochureDownload), "brochure_download", "brochure_download");
      if (ixRng.chance(ixLead.eventQuestion)) addIx(p, seen + hours(delay.eventQuestion), "event_question_submitted", "event_question_submitted");
      if (ixRng.chance(ixLead.registrationStart)) addIx(p, seen + hours(delay.registrationStart), "registration_start_incomplete", "registration_start");
      if (ixRng.chance(ixLead.nurtureEmailSent)) {
        const sent = seen + hours(delay.nurtureEmailSent);
        addIx(p, sent, "nurture_email_sent", "nurture_email_sent");
        if (ixRng.chance(ixLead.nurtureEmailOpenedOfSent)) {
          const opened = sent + hours(delay.nurtureEmailOpened);
          addIx(p, opened, "nurture_email_opened", "nurture_email_opened");
          if (ixRng.chance(ixLead.nurtureEmailClickedOfOpened)) {
            addIx(p, opened + hours(delay.nurtureEmailClicked), "nurture_email_clicked", "nurture_email_clicked");
          }
        }
        if (ixRng.chance(ixLead.optedOutOfSent)) addIx(p, sent + hours(delay.optedOut), "opted_out", "opted_out");
      }
    }
  }
  ixDrafts.sort((a, b) => a.ms - b.ms || compareText(a.person.personId!, b.person.personId!) || a.n - b.n);
  const ixWidth = idWidth(ixDrafts.length, 6);
  const interactionRows = ixDrafts.map((x, i) =>
    makeRow("interactions", ds, {
      person_name: x.person.name,
      ...campaignCols(x.person.campaign),
      owner_name: ownerName(ownerOf(x.person)),
      occurred_at: toIst(x.ms),
      event_type: x.eventType,
      detail: x.detail,
      interaction_id: `LI${pad(i + 1, ixWidth)}`,
      person_id: x.person.personId!,
      owner_id: ownerOf(x.person),
    }),
  );

  // --- daily marketing -------------------------------------------------------------------------

  const mkRng = stream("daily-marketing");
  const ratios = sim.marketingRatios;
  const countBy = (items: { campaign: string; date: string }[]) => {
    const m = new Map<string, number>();
    for (const it of items) m.set(`${it.campaign}|${it.date}`, (m.get(`${it.campaign}|${it.date}`) ?? 0) + 1);
    return m;
  };
  const signUpsByDay = countBy(registrants.map((p) => ({ campaign: p.campaign!.id, date: istDate(p.registeredMs!) })));
  const startsByDay = countBy(
    ixDrafts
      .filter((x) => x.eventType === "registration_start" && x.person.campaign)
      .map((x) => ({ campaign: x.person.campaign!.id, date: istDate(x.ms) })),
  );
  const mmdd = (date: string) => date.slice(5, 7) + date.slice(8, 10);
  const dailyRows: DbRow[] = [];
  for (const run of runs) {
    const c = run.campaign;
    const impressionsTotal = Math.round(c.plannedImpressions * c.simulation.impressionsFactor);
    const impressions = allocateByWeight(
      impressionsTotal,
      run.weights.map((w) => w * mkRng.logNormal(ratios.noiseSigma)),
    );
    const startsPerImpression = run.simSignUps / impressionsTotal / ratios.signUpsPerStart;

    // Spend is posted every `spendPostingEveryDays` days and on the last day.
    const every = sim.spendPostingEveryDays;
    const postingDays = run.days.map((_, i) => (i + 1) % every === 0 || i === run.days.length - 1);
    const periodWeights: number[] = [];
    let acc = 0;
    run.days.forEach((_, i) => {
      acc += impressions[i];
      if (postingDays[i]) {
        periodWeights.push(acc);
        acc = 0;
      }
    });
    const periodSpend = allocateByWeight(run.spendInr, periodWeights);
    let period = 0;

    run.days.forEach((day, i) => {
      const signUps = signUpsByDay.get(`${c.id}|${day}`) ?? 0;
      const identifiedStarts = startsByDay.get(`${c.id}|${day}`) ?? 0;
      const starts = Math.max(
        signUps,
        identifiedStarts,
        Math.round(impressions[i] * startsPerImpression * mkRng.logNormal(ratios.noiseSigma)),
      );
      const sessions = Math.max(starts, Math.round((starts / ratios.startsPerSession) * mkRng.logNormal(ratios.noiseSigma)));
      const clicks = Math.round((sessions / ratios.sessionsPerClick) * mkRng.logNormal(ratios.noiseSigma));
      const dayImpressions = Math.max(impressions[i], clicks);
      const reach = Math.min(dayImpressions, Math.round(dayImpressions * ratios.reachPerImpression * mkRng.logNormal(ratios.noiseSigma)));
      const spend = postingDays[i] ? periodSpend[period++] : 0;
      dailyRows.push(
        makeRow("daily_marketing", ds, {
          campaign_name: c.name,
          owner_name: ownerName(c.ownerId),
          activity_date: day,
          impressions: dayImpressions,
          clicks,
          reported_reach: reach,
          landing_page_sessions: sessions,
          registration_starts: starts,
          marketing_spend_inr: spend,
          platform: c.platform,
          activity_id: `AD-${c.id}-${mmdd(day)}`,
          campaign_id: c.id,
          owner_id: c.ownerId,
        }),
      );
    });
  }
  for (const adj of sim.ledgerAdjustments) {
    const c = campaignsById.get(adj.campaignId);
    if (!c) throw new Error(`ledger adjustment for unknown campaign ${adj.campaignId}`);
    if (!c.spendModelled) throw new Error(`ledger adjustment for ${adj.campaignId}, whose spend is not modelled`);
    dailyRows.push(
      makeRow("daily_marketing", ds, {
        campaign_name: c.name,
        owner_name: ownerName(c.ownerId),
        activity_date: adj.date,
        impressions: 0,
        clicks: 0,
        reported_reach: 0,
        landing_page_sessions: 0,
        registration_starts: 0,
        marketing_spend_inr: adj.amountInr,
        platform: ledgerPlatform,
        activity_id: `AD-${c.id}-${mmdd(adj.date)}`,
        campaign_id: c.id,
        owner_id: c.ownerId,
      }),
    );
  }
  dailyRows.sort(byKey("activity_id"));

  // --- thresholds (per bet; assumptions) -------------------------------------------------------

  const thr = plan.thresholds;
  const inr = (x: number) => `Rs ${x.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const thresholds: DbRow[] = plan.campaigns
    .filter((c) => c.kind === "bet")
    .flatMap((c) => {
      const plannedCost = c.plannedBudgetInr / c.plannedAttendees;
      const cost = thr.costPerAttendee;
      const show = thr.showUpRate;
      return [
        {
          dataset_id: ds,
          is_simulated: true,
          campaign_id: c.id,
          metric: cost.metric,
          direction: cost.direction,
          scale_at: round2(plannedCost * cost.scaleAtMultipleOfPlan),
          change_at: round2(plannedCost * cost.changeAtMultipleOfPlan),
          stop_at: round2(plannedCost * cost.stopAboveMultipleOfPlan),
          check_date: thr.checkDate,
          rationale:
            `Assumption: scale at or below the planned cost per attendee (${inr(round2(plannedCost))} = ` +
            `${inr(c.plannedBudgetInr)} / ${c.plannedAttendees.toLocaleString("en-IN")} planned attendees); ` +
            `watch up to ${cost.changeAtMultipleOfPlan}x; change above it; stop at ${cost.stopAboveMultipleOfPlan}x or more.`,
        },
        {
          dataset_id: ds,
          is_simulated: true,
          campaign_id: c.id,
          metric: show.metric,
          direction: show.direction,
          scale_at: show.scaleAt,
          change_at: show.changeAt,
          stop_at: show.stopBelow,
          check_date: thr.checkDate,
          rationale:
            `Assumption: scale at a show-up rate of ${percent(show.scaleAt)} or more (the deck's target); ` +
            `watch from ${percent(show.changeAt)}; change below ${percent(show.changeAt)}; stop at ${percent(show.stopBelow)} or less.`,
        },
      ];
    });

  // --- campaign plans (planned figures; whether spend is modelled) -----------------------------

  const campaignPlans: DbRow[] = plan.campaigns.map((c) => ({
    dataset_id: ds,
    is_simulated: true,
    campaign_id: c.id,
    kind: c.kind,
    planned_attendees: c.plannedAttendees,
    planned_sign_ups: c.plannedSignUps,
    planned_impressions: c.plannedImpressions,
    planned_spend_inr: c.spendModelled ? c.plannedBudgetInr : null,
    spend_modelled: c.spendModelled,
    basis:
      c.kind === "bet"
        ? "Planned attendees: deck slide 2. Planned spend: deck model (slide 2 rounds it). " +
          "Assumption: planned sign-ups and impressions split the deck funnel in proportion to planned attendees."
        : "Assumption: the base attendees split across the always-on channels; sign-ups = attendees / the deck " +
          "show-up rate. Spend is existing RDV spend that is not modelled (recorded as 0).",
  }));

  const tables: GeneratedTable[] = [
    { table: "event", rows: event },
    { table: "targets", rows: targets },
    { table: "owners", rows: ownerRows },
    { table: "campaigns", rows: campaignRows },
    { table: "people", rows: peopleRows },
    { table: "daily_marketing", rows: dailyRows },
    { table: "interactions", rows: interactionRows },
    { table: "registrations", rows: registrationRows },
    { table: "registration_history", rows: historyRows },
    { table: "checkins", rows: checkinRows },
  ];
  const order = SOURCE_TABLES.map((s) => s.table).join(",");
  if (tables.map((x) => x.table).join(",") !== order) throw new Error("tables are not in SOURCE_TABLES order");
  return { datasetId: ds, tables, thresholds, campaignPlans };
}
