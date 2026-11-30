/**
 * RDV 2026 plan: every number behind the simulated dataset `rdv_2026_plan`.
 *
 * Each value carries a one-line source tag:
 *   deck slide 1  the attendee-sizing slide (base / stretch / ceiling, the funnel for the added attendees)
 *   deck slide 2  the bets slide (the five bets, their budgets and KPIs, the launch roadmap)
 *   deck model    our cost model behind the deck (slide 2 shows these rounded)
 *   assumption    ours, not in the deck
 *
 * scripts/seed_rdv_2026.ts takes every planning number from here; nothing
 * planning-related is written in the script or the generator. Values marked
 * "assumption" are shown with an "Assumption" tag in the UI.
 *
 * The numbers are simulated (is_simulated = true, event.fictional = true):
 * this is a plan, not a record of what happened.
 */
import { addDays, allocateByWeight } from "@/lib/seed/allocate";

export type SourceTag = "deck slide 1" | "deck slide 2" | "deck model" | "assumption";

// --- Headline numbers ---------------------------------------------------------------

const BASE_ATTENDEES = 22_850; // deck slide 1: attendees the always-on channels deliver without the bets
const STRETCH_ATTENDEES = 31_440; // deck slide 1: the attendee goal (base + the bets)
const STRETCH_ADD = 8_590; // deck slide 1: added attendees the five bets must deliver (stretch - base)
const CEILING_ATTENDEES = 38_110; // deck slide 1: the most the venue and gates can take
const SHOW_UP_RATE = 0.72; // deck slide 1: share of sign-ups who check in
const MARKETING_BUDGET_INR = 188_453; // deck model, slide 2 shows rounded: the five bet costs summed
const FUNNEL_IMPRESSIONS = 852_000; // deck slide 1: 8.52 lakh impressions for the added attendees
const FUNNEL_REGISTER_RATE = 0.014; // deck slide 1: 1.4% of impressions register
const FUNNEL_SIGN_UPS = 11_930; // deck slide 1: sign-ups for the added attendees
const FUNNEL_CHECK_INS = 8_590; // deck slide 1: check-ins (= added attendees)
const CAMPUSFEST_REVISED_IDENTIFIED_GOAL = 3_600; // assumption: campusfest_2025 "Attendee revised plan" identified_external_people_goal
const CAMPUSFEST_REVISED_REGISTRATION_GOAL = 3_200; // assumption: campusfest_2025 "Attendee revised plan" registration_goal

const REGISTRATION_GOAL = Math.round(STRETCH_ATTENDEES / SHOW_UP_RATE); // assumption: the 72% show-up rate applies to all attendees
const IDENTIFIED_EXTERNAL_PEOPLE_GOAL = Math.round(
  (REGISTRATION_GOAL * CAMPUSFEST_REVISED_IDENTIFIED_GOAL) / CAMPUSFEST_REVISED_REGISTRATION_GOAL,
); // assumption: identified people per registration as in the campusfest_2025 revised plan

// --- Calendar ---------------------------------------------------------------------------

const FEST_START_DATE = "2026-09-28"; // deck slide 1: Rendezvous 2026 opens (Monday)
const FEST_END_DATE = "2026-10-01"; // deck slide 1: Rendezvous 2026 closes (Thursday)
const GATE_OPENS = "10:00:00"; // assumption: daily gate opening time
const GATE_CLOSES = "22:00:00"; // assumption: daily gate closing time (after the evening Live Stages)
const HISTORY_START = "2026-08-01"; // assumption: first day of simulated records
const HISTORY_END = "2026-10-05"; // assumption: last day of simulated records (4 days after the fest)
const PLAN_TIME = "09:00:00"; // assumption: plans take effect at 09:00 IST, as in campusfest_2025
const IST = "+05:30"; // assumption: IST, the fest's local time

/** T-n = the fest's first day minus 7n days. */
const tMinus = (weeks: number) => addDays(FEST_START_DATE, -7 * weeks);
const ist = (date: string, time: string) => `${date}T${time}${IST}`;

// --- Types ------------------------------------------------------------------------------

export type CampaignKind = "bet" | "always_on";

/** A launch window in weeks before the fest. `endWeeksBefore: "fest"` runs until the fest closes. */
export interface LaunchWindow {
  startWeeksBefore: number | "history_start";
  endWeeksBefore: number | "fest";
}

export interface PlanCampaign {
  id: string;
  kind: CampaignKind;
  name: string;
  ownerId: string;
  audience: string;
  venue: string | null;
  kpi: string | null;
  objective: string;
  /** Must be a `channel` value that campusfest_2025 uses. */
  channel: string;
  /** Must be a `platform` value that campusfest_2025 uses. */
  platform: string;
  window: LaunchWindow;
  plannedStartAt: string;
  plannedEndAt: string;
  plannedAttendees: number;
  plannedSignUps: number;
  plannedImpressions: number;
  /** Planned spend in whole INR. 0 with spendModelled = false: existing spend we do not model. */
  plannedBudgetInr: number;
  /** False: spend is recorded as 0 because it is not modelled. Cost per attendee is then "not modelled", never 0. */
  spendModelled: boolean;
  /** Simulated outcome knobs (all assumptions). */
  simulation: {
    signUpFactor: number;
    showUpRate: number;
    spendFactor: number;
    impressionsFactor: number;
    /** Relative sign-up weight on fest days (on-the-day sign-ups). */
    festDayFactor: number;
    /** Check-ins in the evening slot only (after-class day-outers). */
    eveningCheckIns: boolean;
  };
}

type Range = readonly [number, number];
type StoryBase = { id: string; title: string; narrative: string };

/** A story the simulated data is built to tell, with the check that proves it. */
export type DemoStory =
  | (StoryBase & {
      kind: "show_up_gap";
      campaignId: string;
      signUpsWithinShareOfPlan: number;
      showUpRange: Range;
      targetShowUpRate: number;
    })
  | (StoryBase & { kind: "cost_outlier"; campaignId: string; minMultipleOfPeerMedian: number })
  | (StoryBase & { kind: "beats_target"; campaignId: string; overPlanRange: Range })
  | (StoryBase & { kind: "on_plan"; campaignIds: readonly string[]; withinShareOfPlan: number })
  | (StoryBase & { kind: "total_below_ceiling"; ceiling: number });

type StatusPath = { path: readonly string[]; weight: number };

export interface RdvPlan {
  datasetId: string;
  isSimulated: true;
  event: {
    name: string;
    host: string;
    startDate: string;
    endDate: string;
    startsAt: string;
    endsAt: string;
    gateOpens: string;
    gateCloses: string;
    timezone: string;
    currency: string;
    historyStart: string;
    historyEnd: string;
    fictional: boolean;
  };
  attendeeDefinition: string;
  referenceLines: { base: number; stretch: number; stretchAdd: number; ceiling: number };
  targets: {
    effectiveAt: string;
    targetVersion: string;
    uniqueExternalVisitorsGoal: number;
    marketingBudgetInr: number;
    registrationGoal: number;
    identifiedExternalPeopleGoal: number;
    campusfestRevisedPlan: { identifiedExternalPeopleGoal: number; registrationGoal: number };
  };
  funnel: { impressions: number; registerRate: number; signUps: number; showUpRate: number; checkIns: number };
  owners: readonly { id: string; name: string }[];
  campaigns: readonly PlanCampaign[];
  campaignRecordsCreatedAt: string;
  walkIns: { plannedAttendees: number; ownerId: string; signUpFactor: number };
  milestones: readonly { id: string; name: string; startDate: string; endDate: string; description: string }[];
  thresholds: {
    checkDate: string | null;
    costPerAttendee: {
      metric: string;
      direction: "lower_is_better";
      scaleAtMultipleOfPlan: number;
      changeAtMultipleOfPlan: number;
      stopAboveMultipleOfPlan: number;
    };
    showUpRate: { metric: string; direction: "higher_is_better"; scaleAt: number; changeAt: number; stopBelow: number };
  };
  demoStories: readonly DemoStory[];
  simulation: {
    randomSeed: number;
    unregisteredLeadsPerRegistrant: number;
    internalPeople: { count: number; showUpRate: number; campaignId: string };
    staffPeople: number;
    testPeople: number;
    leadTimeDays: { max: number; mean: number };
    dailyShape: {
      rampDays: number;
      finalPushDays: number;
      finalPushFactor: number;
      weekdayFactors: readonly number[];
      noiseSigma: number;
    };
    registrationHourWeights: readonly number[];
    festDayRegistrationCutoffHour: number;
    festDayWeights: readonly number[];
    daysAttendedWeights: readonly number[];
    checkInHourWeights: readonly number[];
    eveningCheckInHourWeights: readonly number[];
    eveningStartHour: number;
    manualCheckInShare: number;
    failedAttempts: { deniedShareOfNoShows: number; pendingShareOfNoShows: number; pendingBeforeAdmitShare: number };
    statusPaths: { attendee: readonly StatusPath[]; noShow: readonly StatusPath[] };
    statusDelayHours: {
      confirmed: Range;
      cancelled: Range;
      waitlisted: Range;
      reconfirmed: Range;
      confirmedFromWaitlist: Range;
    };
    timing: {
      sameDayEntryAfterSignUpMinutes: Range;
      pendingScanBeforeAdmitMinutes: Range;
      lastStatusBeforeEntryMinutes: number;
      registrationStartBeforeSignUpMinutes: Range;
      leadActionDelayHours: {
        brochureDownload: Range;
        eventQuestion: Range;
        registrationStart: Range;
        nurtureEmailSent: Range;
        nurtureEmailOpened: Range;
        nurtureEmailClicked: Range;
        optedOut: Range;
      };
    };
    marketingRatios: {
      reachPerImpression: number;
      sessionsPerClick: number;
      startsPerSession: number;
      signUpsPerStart: number;
      noiseSigma: number;
    };
    spendPostingEveryDays: number;
    ledgerAdjustmentPlatform: string;
    ledgerAdjustments: readonly { campaignId: string; date: string; amountInr: number }[];
    interactions: {
      lead: {
        brochureDownload: number;
        nurtureEmailSent: number;
        nurtureEmailOpenedOfSent: number;
        nurtureEmailClickedOfOpened: number;
        optedOutOfSent: number;
        eventQuestion: number;
        registrationStart: number;
      };
      registrant: { pageVisit: number; registrationStart: number };
    };
  };
}

// --- Owners -----------------------------------------------------------------------------

export const OWNERS = [
  { id: "RDV-PUB", name: "Publicity lead" }, // assumption: role-based owner, not a person
  { id: "RDV-CMP", name: "Competitions lead" }, // assumption: role-based owner, not a person
  { id: "RDV-OUT", name: "Outreach lead" }, // assumption: role-based owner, not a person
  { id: "RDV-CRT", name: "Creator lead" }, // assumption: role-based owner, not a person
] as const;

// --- The five bets (deck slide 2) ------------------------------------------------------

interface BetInput {
  id: string;
  name: string;
  ownerId: string;
  audience: string;
  venue: string;
  kpi: string;
  objective: string;
  channel: string;
  platform: string;
  window: LaunchWindow;
  addedAttendees: number;
  /** Whole INR, from the cost model; slide 2 shows it rounded to Rs 0.1k. */
  costInr: number;
  simulation: PlanCampaign["simulation"];
}

const BET_INPUTS: BetInput[] = [
  {
    id: "RDV-B1",
    name: "Quiz Circuit", // deck slide 2
    ownerId: "RDV-CMP", // assumption: owner role
    audience: "Club members", // deck slide 2
    venue: "LHC quiz halls", // deck slide 2
    kpi: "Teams per college", // deck slide 2
    objective: "Bring college quiz-club teams to an inter-college quiz circuit in the LHC quiz halls", // deck slide 2
    channel: "college_partners", // assumption: nearest campusfest_2025 channel
    platform: "campaign link analytics", // assumption: nearest campusfest_2025 platform
    window: { startWeeksBefore: 6, endWeeksBefore: 3 }, // deck slide 2: T-6 to T-3
    addedAttendees: 1_720, // deck slide 2
    costInr: 29_684, // deck model, slide 2 shows rounded (Rs 29.7k)
    simulation: {
      signUpFactor: 1.16, // assumption: demo story, sign-ups beat plan
      showUpRate: 0.745, // assumption: teams that sign up turn up
      spendFactor: 0.97, // assumption
      impressionsFactor: 1.0, // assumption
      festDayFactor: 0.2, // assumption: few on-the-day sign-ups
      eveningCheckIns: false, // assumption
    },
  },
  {
    id: "RDV-B2",
    name: "Squad Pass", // deck slide 2
    ownerId: "RDV-OUT", // assumption: owner role
    audience: "Society teams", // deck slide 2
    venue: "OAT + halls", // deck slide 2
    kpi: "Supporters per team", // deck slide 2
    objective: "Sell group passes to society teams so each team brings its supporters to the OAT and halls", // deck slide 2
    channel: "referrals", // assumption: nearest campusfest_2025 channel
    platform: "campaign link analytics", // assumption: nearest campusfest_2025 platform
    window: { startWeeksBefore: 8, endWeeksBefore: 4 }, // deck slide 2: T-8 to T-4
    addedAttendees: 1_750, // deck slide 2
    costInr: 34_977, // deck model, slide 2 shows rounded (Rs 35.0k)
    simulation: {
      signUpFactor: 1.03, // assumption: on plan
      showUpRate: 0.71, // assumption: on plan
      spendFactor: 1.04, // assumption: before the vendor credit below
      impressionsFactor: 1.0, // assumption
      festDayFactor: 0.2, // assumption
      eveningCheckIns: false, // assumption
    },
  },
  {
    id: "RDV-B3",
    name: "Evening Pass", // deck slide 2
    ownerId: "RDV-PUB", // assumption: owner role
    audience: "After-class day-outers", // deck slide 2
    venue: "Live Stages", // deck slide 2
    kpi: "Show-up rate", // deck slide 2
    objective: "Sell an evening-only pass to students from nearby colleges who come after class for the Live Stages", // deck slide 2
    channel: "paid_social", // assumption: nearest campusfest_2025 channel
    platform: "paid platform", // assumption: nearest campusfest_2025 platform
    window: { startWeeksBefore: 3, endWeeksBefore: "fest" }, // deck slide 2: T-3 to fest
    addedAttendees: 3_430, // deck slide 2
    costInr: 49_354, // deck model, slide 2 shows rounded (Rs 49.4k)
    simulation: {
      signUpFactor: 1.0, // assumption: demo story, sign-ups on plan
      showUpRate: 0.55, // assumption: demo story, show-up well below the 72% target
      spendFactor: 1.0, // assumption
      impressionsFactor: 1.0, // assumption
      festDayFactor: 1.4, // assumption: many on-the-day sign-ups
      eveningCheckIns: true, // deck slide 2: evening pass
    },
  },
  {
    id: "RDV-B4",
    name: "Battle Pool", // deck slide 2
    ownerId: "RDV-CMP", // assumption: owner role
    audience: "Society crews", // deck slide 2
    venue: "Red Square", // deck slide 2
    kpi: "Crews entered", // deck slide 2
    objective: "Get dance, music and street crews from society circuits to enter a battle pool at Red Square", // deck slide 2
    channel: "community", // assumption: nearest campusfest_2025 channel
    platform: "campaign link analytics", // assumption: nearest campusfest_2025 platform
    window: { startWeeksBefore: 4, endWeeksBefore: "fest" }, // deck slide 2: T-4 to fest
    addedAttendees: 1_010, // deck slide 2
    costInr: 28_662, // deck model, slide 2 shows rounded (Rs 28.7k)
    simulation: {
      signUpFactor: 0.96, // assumption: slightly under plan
      showUpRate: 0.7, // assumption: on plan
      spendFactor: 1.03, // assumption
      impressionsFactor: 1.0, // assumption
      festDayFactor: 0.4, // assumption
      eveningCheckIns: false, // assumption
    },
  },
  {
    id: "RDV-B5",
    name: "Creator Links", // deck slide 2
    ownerId: "RDV-CRT", // assumption: owner role
    audience: "Creator followers", // deck slide 2
    venue: "Dogra Hall", // deck slide 2
    kpi: "Sign-ups per link", // deck slide 2
    objective: "Give student creators tracked sign-up links that bring their followers to creator sessions in Dogra Hall", // deck slide 2
    channel: "creators", // assumption: nearest campusfest_2025 channel
    platform: "paid platform", // assumption: nearest campusfest_2025 platform
    window: { startWeeksBefore: 5, endWeeksBefore: "fest" }, // deck slide 2: T-5 to fest
    addedAttendees: 680, // deck slide 2
    costInr: 45_776, // deck model, slide 2 shows rounded (Rs 45.8k)
    simulation: {
      signUpFactor: 0.9, // assumption: demo story, links under-deliver
      showUpRate: 0.66, // assumption: demo story, followers show up less
      spendFactor: 1.04, // assumption: demo story, creator fees run over
      impressionsFactor: 1.0, // assumption
      festDayFactor: 0.5, // assumption
      eveningCheckIns: false, // assumption
    },
  },
];


// The deck gives the funnel for the added attendees in total; split it
// across the bets in proportion to their added attendees.
const BET_SIGN_UPS = allocateByWeight(
  FUNNEL_SIGN_UPS,
  BET_INPUTS.map((b) => b.addedAttendees),
); // assumption: each bet's sign-ups in proportion to its added attendees
const BET_IMPRESSIONS = allocateByWeight(
  FUNNEL_IMPRESSIONS,
  BET_INPUTS.map((b) => b.addedAttendees),
); // assumption: each bet's impressions in proportion to its added attendees

// --- The always-on channels -------------------------------------------------------------

interface AlwaysOnInput {
  id: string;
  name: string;
  ownerId: string;
  audience: string;
  objective: string;
  channel: string;
  platform: string;
  shareOfBase: number;
  registerRate: number;
  simulation: PlanCampaign["simulation"];
}

const ALWAYS_ON_INPUTS: AlwaysOnInput[] = [
  {
    id: "RDV-AO1",
    name: "Organic social", // deck slide 2
    ownerId: "RDV-PUB", // assumption: owner role
    audience: "Followers of the RDV social handles", // assumption
    objective: "Always-on posts on the RDV handles that keep the base audience registering", // assumption
    channel: "organic", // assumption: nearest campusfest_2025 channel
    platform: "campaign link analytics", // assumption: nearest campusfest_2025 platform
    shareOfBase: 0.43, // assumption: share of the 22,850 base
    registerRate: 0.011, // assumption: sign-ups per impression
    simulation: {
      signUpFactor: 1.02, // assumption
      showUpRate: 0.72, // assumption: deck show-up rate
      spendFactor: 1, // assumption (spend not modelled)
      impressionsFactor: 1.0, // assumption
      festDayFactor: 0.5, // assumption
      eveningCheckIns: false, // assumption
    },
  },
  {
    id: "RDV-AO2",
    name: "Campus ambassadors", // deck slide 2
    ownerId: "RDV-OUT", // assumption: owner role
    audience: "Students reached by RDV ambassadors at their colleges", // assumption
    objective: "Always-on ambassador network that signs up students at partner colleges", // assumption
    channel: "ambassadors", // assumption: nearest campusfest_2025 channel
    platform: "campaign link analytics", // assumption: nearest campusfest_2025 platform
    shareOfBase: 0.33, // assumption: share of the 22,850 base
    registerRate: 0.024, // assumption: sign-ups per impression
    simulation: {
      signUpFactor: 0.99, // assumption
      showUpRate: 0.73, // assumption
      spendFactor: 1, // assumption (spend not modelled)
      impressionsFactor: 1.0, // assumption
      festDayFactor: 0.3, // assumption
      eveningCheckIns: false, // assumption
    },
  },
  {
    id: "RDV-AO3",
    name: "Unstop listings", // deck slide 2
    ownerId: "RDV-CMP", // assumption: owner role
    audience: "Students browsing competition listings on Unstop", // assumption
    objective: "Always-on competition listings on Unstop that bring participants and their friends", // assumption
    channel: "organic", // assumption: nearest campusfest_2025 channel
    platform: "campaign link analytics", // assumption: nearest campusfest_2025 platform
    shareOfBase: 0.19, // assumption: share of the 22,850 base
    registerRate: 0.018, // assumption: sign-ups per impression
    simulation: {
      signUpFactor: 1.03, // assumption
      showUpRate: 0.71, // assumption
      spendFactor: 1, // assumption (spend not modelled)
      impressionsFactor: 1.0, // assumption
      festDayFactor: 0.2, // assumption
      eveningCheckIns: false, // assumption
    },
  },
];

const WALK_IN_SHARE_OF_BASE = 0.05; // assumption: on-the-spot entries at the gate, part of the base

const BASE_ATTENDEES_SPLIT = allocateByWeight(BASE_ATTENDEES, [
  ...ALWAYS_ON_INPUTS.map((a) => a.shareOfBase),
  WALK_IN_SHARE_OF_BASE,
]); // assumption: the base split across the always-on channels and walk-ins
const WALK_IN_ATTENDEES = BASE_ATTENDEES_SPLIT.at(-1)!;

// --- Campaign rows ----------------------------------------------------------------------

const festOpensAt = ist(FEST_START_DATE, GATE_OPENS);
const festClosesAt = ist(FEST_END_DATE, GATE_CLOSES);

function windowStart(window: LaunchWindow): string {
  return window.startWeeksBefore === "history_start"
    ? ist(HISTORY_START, PLAN_TIME)
    : ist(tMinus(window.startWeeksBefore), PLAN_TIME);
}
function windowEnd(window: LaunchWindow): string {
  return window.endWeeksBefore === "fest" ? festClosesAt : ist(tMinus(window.endWeeksBefore), "23:59:59");
}

const BETS: PlanCampaign[] = BET_INPUTS.map((b, i) => ({
  id: b.id,
  kind: "bet",
  name: b.name,
  ownerId: b.ownerId,
  audience: b.audience,
  venue: b.venue,
  kpi: b.kpi,
  objective: b.objective,
  channel: b.channel,
  platform: b.platform,
  window: b.window,
  plannedStartAt: windowStart(b.window),
  plannedEndAt: windowEnd(b.window),
  plannedAttendees: b.addedAttendees,
  plannedSignUps: BET_SIGN_UPS[i],
  plannedImpressions: BET_IMPRESSIONS[i],
  plannedBudgetInr: b.costInr,
  spendModelled: true,
  simulation: b.simulation,
}));

const ALWAYS_ON_WINDOW: LaunchWindow = { startWeeksBefore: "history_start", endWeeksBefore: "fest" }; // assumption: always on for the whole run-up

const ALWAYS_ON: PlanCampaign[] = ALWAYS_ON_INPUTS.map((a, i) => {
  const plannedSignUps = Math.round(BASE_ATTENDEES_SPLIT[i] / SHOW_UP_RATE); // assumption: deck show-up rate
  return {
    id: a.id,
    kind: "always_on",
    name: a.name,
    ownerId: a.ownerId,
    audience: a.audience,
    venue: null,
    kpi: null,
    objective: a.objective,
    channel: a.channel,
    platform: a.platform,
    window: ALWAYS_ON_WINDOW,
    plannedStartAt: windowStart(ALWAYS_ON_WINDOW),
    plannedEndAt: windowEnd(ALWAYS_ON_WINDOW),
    plannedAttendees: BASE_ATTENDEES_SPLIT[i],
    plannedSignUps,
    plannedImpressions: Math.round(plannedSignUps / a.registerRate),
    // Existing RDV spend that we do not model: recorded as 0, and cost per
    // attendee is "not modelled", never 0.
    plannedBudgetInr: 0, // assumption: existing RDV spend, not modelled, recorded as 0
    spendModelled: false,
    simulation: a.simulation,
  };
});

// --- The plan ---------------------------------------------------------------------------

export const RDV_2026_PLAN: RdvPlan = {
  datasetId: "rdv_2026_plan",
  isSimulated: true,

  event: {
    name: "Rendezvous 2026", // deck slide 1
    host: "IIT Delhi", // deck slide 1
    startDate: FEST_START_DATE,
    endDate: FEST_END_DATE,
    startsAt: festOpensAt,
    endsAt: festClosesAt,
    gateOpens: GATE_OPENS,
    gateCloses: GATE_CLOSES,
    timezone: "Asia/Kolkata", // assumption: IST, the fest's local time
    currency: "INR", // assumption: Indian rupees
    historyStart: HISTORY_START,
    historyEnd: HISTORY_END,
    fictional: true, // assumption: every record is simulated
  },

  /** Who counts as an attendee. The metrics use exactly this. */
  attendeeDefinition:
    "A non-IITD student (person_type external) admitted at the gate with a verified college-ID check-in " +
    "(result admitted, verification verified), counted once across the 4 days.", // deck slide 1

  /** Reference lines for charts (config only; not stored in the database). */
  referenceLines: {
    base: BASE_ATTENDEES,
    stretch: STRETCH_ATTENDEES,
    stretchAdd: STRETCH_ADD,
    ceiling: CEILING_ATTENDEES,
  },

  /** The one targets version, as stored in the `targets` table. */
  targets: {
    effectiveAt: ist(HISTORY_START, PLAN_TIME), // deck slide 1: in force from 1 Aug 2026
    targetVersion: "RDV 2026 stretch plan", // assumption: label
    uniqueExternalVisitorsGoal: STRETCH_ATTENDEES,
    marketingBudgetInr: MARKETING_BUDGET_INR,
    registrationGoal: REGISTRATION_GOAL,
    identifiedExternalPeopleGoal: IDENTIFIED_EXTERNAL_PEOPLE_GOAL,
    /** The campusfest_2025 ratio behind identifiedExternalPeopleGoal; the seed checks it against the database. */
    campusfestRevisedPlan: {
      identifiedExternalPeopleGoal: CAMPUSFEST_REVISED_IDENTIFIED_GOAL,
      registrationGoal: CAMPUSFEST_REVISED_REGISTRATION_GOAL,
    },
  },

  /** The deck's funnel for the attendees the bets add. */
  funnel: {
    impressions: FUNNEL_IMPRESSIONS,
    registerRate: FUNNEL_REGISTER_RATE,
    signUps: FUNNEL_SIGN_UPS,
    showUpRate: SHOW_UP_RATE,
    checkIns: FUNNEL_CHECK_INS,
  },

  owners: OWNERS,
  campaigns: [...BETS, ...ALWAYS_ON],
  campaignRecordsCreatedAt: ist(HISTORY_START, PLAN_TIME), // assumption: campaign records are created when the plan takes effect

  /** Walk-ins: no campaign and no registration; part of the base. */
  walkIns: {
    plannedAttendees: WALK_IN_ATTENDEES,
    ownerId: "RDV-OUT", // assumption: the gate team owns walk-ins
    signUpFactor: 1.0, // assumption: walk-ins on plan
  },

  /** Product milestones on the roadmap: not campaigns, so not campaign rows. */
  milestones: [
    {
      id: "M1",
      name: "One pass + Gate 1 check-in", // deck slide 2
      startDate: tMinus(8), // deck slide 2: T-8
      endDate: tMinus(6), // deck slide 2: T-6
      description: "One pass for every event, and verified college-ID check-in at Gate 1", // deck slide 2
    },
  ],

  /**
   * Decision thresholds seeded per bet. All are assumptions. The metrics layer reads them as: scale at or
   * better than scale_at, stop at or worse than stop_at, change worse than change_at, watch in between.
   */
  thresholds: {
    checkDate: null, // assumption: the rule applies on any check date
    costPerAttendee: {
      metric: "cost_per_attendee",
      direction: "lower_is_better",
      scaleAtMultipleOfPlan: 1, // assumption: scale at or below the planned cost per head
      changeAtMultipleOfPlan: 1.5, // assumption: watch up to 1.5x the planned cost per head, change above it
      stopAboveMultipleOfPlan: 2, // assumption: stop at 2x the planned cost per head or more
    },
    showUpRate: {
      metric: "show_up_rate",
      direction: "higher_is_better",
      scaleAt: 0.72, // assumption: scale at 72% or more (the deck's show-up rate)
      changeAt: 0.6, // assumption: watch from 60% up to 72%, change below 60%
      stopBelow: 0.5, // assumption: stop at 50% or less
    },
  },

  /** The stories the simulated data is built to tell. The seed checks each one. */
  demoStories: [
    {
      id: "evening_pass_show_up_gap",
      kind: "show_up_gap",
      campaignId: "RDV-B3",
      title: "Evening Pass: sign-ups on plan, show-up far below target",
      narrative: "B3 Evening Pass gets its sign-ups, but only about 55% of them show up against the 72% target.",
      signUpsWithinShareOfPlan: 0.05, // assumption: "on plan" = within 5% of planned sign-ups
      showUpRange: [0.52, 0.58], // assumption: "around 55%"
      targetShowUpRate: SHOW_UP_RATE,
    },
    {
      id: "creator_links_cost_outlier",
      kind: "cost_outlier",
      campaignId: "RDV-B5",
      title: "Creator Links: the most expensive attendees",
      narrative: "B5 Creator Links costs at least 3x the median cost per attendee of the other bets (planned about Rs 67).",
      minMultipleOfPeerMedian: 3, // assumption: from the story brief
    },
    {
      id: "quiz_circuit_beats_target",
      kind: "beats_target",
      campaignId: "RDV-B1",
      title: "Quiz Circuit: beats its target",
      narrative: "B1 Quiz Circuit beats its +1,720 attendee target by 15 to 25%.",
      overPlanRange: [0.15, 0.25], // assumption: from the story brief
    },
    {
      id: "squad_pass_and_battle_pool_on_plan",
      kind: "on_plan",
      campaignIds: ["RDV-B2", "RDV-B4"],
      title: "Squad Pass and Battle Pool: on plan",
      narrative: "B2 Squad Pass and B4 Battle Pool land within 10% of their planned attendees.",
      withinShareOfPlan: 0.1, // assumption: from the story brief
    },
    {
      id: "total_below_ceiling",
      kind: "total_below_ceiling",
      title: "Total attendees stay below the ceiling",
      narrative: "All attendees together stay below the 38,110 ceiling.",
      ceiling: CEILING_ATTENDEES,
    },
  ],

  /** How the simulator turns the plan into daily records. All are assumptions. */
  simulation: {
    randomSeed: 20_260_928, // assumption: fixed seed so every run gives the same data
    unregisteredLeadsPerRegistrant: 0.15, // assumption: identified people who never register, per registrant
    internalPeople: { count: 400, showUpRate: 0.6, campaignId: "RDV-AO1" }, // assumption: IITD students (excluded from attendees)
    staffPeople: 60, // assumption: festival staff scanned at the gate (excluded)
    testPeople: 20, // assumption: scanner test identities (excluded)
    leadTimeDays: { max: 10, mean: 3 }, // assumption: days from first seen to registration
    dailyShape: {
      rampDays: 7, // assumption: days a campaign takes to reach full volume
      finalPushDays: 10, // assumption: the last days before the fest get more sign-ups
      finalPushFactor: 1.6, // assumption
      weekdayFactors: [0.8, 1.05, 1.1, 1.1, 1.05, 1.0, 0.85], // assumption: Sunday..Saturday
      noiseSigma: 0.28, // assumption: day-to-day noise (log-normal sigma)
    },
    registrationHourWeights: [
      0.4, 0.2, 0.1, 0.05, 0.05, 0.1, 0.3, 0.6, 1.0, 1.4, 1.6, 1.7, 1.8, 1.9, 1.9, 1.8, 1.8, 1.9, 2.1, 2.4, 2.6, 2.5,
      1.9, 1.0,
    ], // assumption: sign-ups by hour of day (IST, 00..23)
    festDayRegistrationCutoffHour: 19, // assumption: on fest days, sign-ups that can still attend happen before 19:00
    festDayWeights: [0.22, 0.24, 0.26, 0.28], // assumption: attendance by fest day (day 4 has the finale)
    daysAttendedWeights: [0.5, 0.28, 0.14, 0.08], // assumption: attendees coming on 1, 2, 3 or 4 days
    checkInHourWeights: [1.6, 1.8, 1.3, 1.1, 1.0, 1.0, 1.1, 1.4, 2.2, 2.0, 1.2, 0.5], // assumption: gate entries by hour, 10:00..21:00
    eveningCheckInHourWeights: [1.2, 2.4, 2.6, 1.6, 0.6], // assumption: evening entries by hour, 17:00..21:00
    eveningStartHour: 17, // assumption: the evening slot starts at 17:00
    manualCheckInShare: 0.05, // assumption: registered entries keyed in by hand
    failedAttempts: {
      deniedShareOfNoShows: 0.03, // assumption: no-shows turned away at the gate (ID check failed)
      pendingShareOfNoShows: 0.015, // assumption: no-shows with an unresolved, unverified scan
      pendingBeforeAdmitShare: 0.01, // assumption: attendees whose first scan was pending before admission
    },
    statusPaths: {
      attendee: [
        { path: ["interested", "confirmed"], weight: 0.965 }, // assumption
        { path: ["interested", "confirmed", "cancelled", "confirmed"], weight: 0.025 }, // assumption
        { path: ["interested", "waitlisted", "confirmed"], weight: 0.01 }, // assumption
      ], // assumption: status histories of people who attend
      noShow: [
        { path: ["interested", "confirmed"], weight: 0.62 }, // assumption
        { path: ["interested", "confirmed", "cancelled"], weight: 0.22 }, // assumption
        { path: ["interested", "waitlisted"], weight: 0.09 }, // assumption
        { path: ["interested"], weight: 0.07 }, // assumption
      ], // assumption: status histories of registrants who do not attend
    },
    statusDelayHours: {
      confirmed: [0.5, 48], // assumption
      cancelled: [24, 336], // assumption
      waitlisted: [1, 24], // assumption
      reconfirmed: [24, 168], // assumption
      confirmedFromWaitlist: [12, 120], // assumption
    }, // assumption: hours between status changes (uniform range)
    timing: {
      sameDayEntryAfterSignUpMinutes: [20, 120], // assumption: same-day sign-ups reach the gate 20 min to 2 h later
      pendingScanBeforeAdmitMinutes: [1, 5], // assumption: a pending scan comes 1 to 5 min before admission
      lastStatusBeforeEntryMinutes: 1, // assumption: the last status change is at least a minute before entry
      registrationStartBeforeSignUpMinutes: [2, 30], // assumption: identified form start before completing sign-up
      leadActionDelayHours: {
        brochureDownload: [0.1, 48], // assumption
        eventQuestion: [1, 168], // assumption
        registrationStart: [0.5, 240], // assumption
        nurtureEmailSent: [24, 120], // assumption
        nurtureEmailOpened: [0.5, 48], // assumption
        nurtureEmailClicked: [0.02, 3], // assumption
        optedOut: [24, 240], // assumption
      }, // assumption: hours after the previous lead action (uniform range)
    },
    marketingRatios: {
      reachPerImpression: 0.62, // assumption: campusfest_2025 is about 0.65
      sessionsPerClick: 0.77, // assumption: campusfest_2025 is about 0.76
      startsPerSession: 0.5, // assumption
      signUpsPerStart: 0.65, // assumption: completed sign-ups per form start
      noiseSigma: 0.08, // assumption: noise on each daily ratio
    },
    spendPostingEveryDays: 7, // assumption: spend is posted weekly (invoices), and on the last day
    ledgerAdjustmentPlatform: "marketing ledger adjustment", // assumption: the campusfest_2025 platform label for ledger corrections
    ledgerAdjustments: [
      { campaignId: "RDV-B2", date: "2026-10-03", amountInr: -700 }, // assumption: a vendor credit after the fest
    ],
    interactions: {
      // Trimmed to keep the database under its 250 MB budget: every lead keeps
      // its first page visit; follow-up actions are rarer. No demo story uses them.
      lead: {
        brochureDownload: 0.15, // assumption
        nurtureEmailSent: 0.2, // assumption
        nurtureEmailOpenedOfSent: 0.5, // assumption
        nurtureEmailClickedOfOpened: 0.3, // assumption
        optedOutOfSent: 0.08, // assumption
        eventQuestion: 0.03, // assumption
        registrationStart: 0.12, // assumption
      }, // assumption: share of unregistered leads with each action
      registrant: { pageVisit: 0.03, registrationStart: 0.05 }, // assumption: kept light
    },
  },
};
