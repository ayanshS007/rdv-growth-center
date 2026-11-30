import { sqlLiteral } from "@/lib/db/sql-runner";

/**
 * Per-campaign outcomes: registrants, attendees, show-up rate, spend and cost
 * per attendee. Works on any dataset (campusfest_2025 and rdv_2026_plan).
 *
 * Definitions:
 * - Attendee: a person with person_type "external" who has at least one
 *   check-in with result "admitted" and verification "verified". Counted once,
 *   however many days or scans.
 * - Registrant of a campaign: an external person whose first registration
 *   (by registered_at, then registration_id) records that campaign as its
 *   acquisition source. Attendees are attributed the same way; attendees with
 *   no registration (walk-ins) are unattributed.
 * - Attendees per registrant: attendees / registrants of the campaign. This is
 *   the deck's "show-up rate" (check-ins per sign-up), which the seed's demo
 *   stories are written in. The metrics layer's show_up_rate is a different
 *   ratio, attended / confirmed (src/lib/metrics/engine.ts).
 * - Spend: net marketing_spend_inr of the campaign (credits are negative).
 * - Cost per attendee: spend / attendees, or "not modelled" when the campaign's
 *   spend is not modelled (never 0), or "no attendees".
 *
 * computeCampaignOutcomes() works on rows in memory; campaignOutcomesSql()
 * computes the same counts in the database, and outcomesFromCounts() turns
 * either into outcomes, so both paths share the ratio logic.
 */

export const ATTENDEE_RULE = { personType: "external", result: "admitted", verification: "verified" } as const;

export type CostPerAttendee =
  | { status: "ok"; value: number }
  | { status: "not_modelled"; value: null }
  | { status: "no_attendees"; value: null };

export interface CampaignCounts {
  campaignId: string;
  registrants: number;
  attendees: number;
  spendInr: number;
}

export interface CampaignOutcome extends CampaignCounts {
  /** attendees / registrants (the deck's show-up rate); null with no registrants. Not the metrics layer's show_up_rate (attended / confirmed). */
  attendeesPerRegistrant: number | null;
  costPerAttendee: CostPerAttendee;
}

export interface DatasetOutcomes {
  campaigns: CampaignOutcome[];
  /** All attendees (attributed or not). */
  attendees: number;
  /** Attendees without a registration (walk-ins). */
  unattributedAttendees: number;
}

type Row = Readonly<Record<string, unknown>>;

export interface OutcomeTables {
  campaigns: readonly Row[];
  people: readonly Row[];
  registrations: readonly Row[];
  checkins: readonly Row[];
  dailyMarketing: readonly Row[];
}

export interface OutcomeOptions {
  /** Campaigns whose spend is not modelled: their cost per attendee is "not modelled". */
  spendNotModelled?: readonly string[];
}

const text = (row: Row, column: string) => {
  const value = row[column];
  if (typeof value !== "string") throw new Error(`expected text in ${column}, got ${JSON.stringify(value)}`);
  return value;
};

export function outcomesFromCounts(
  counts: readonly CampaignCounts[],
  totals: { attendees: number; unattributedAttendees: number },
  options: OutcomeOptions = {},
): DatasetOutcomes {
  const notModelled = new Set(options.spendNotModelled ?? []);
  const campaigns = counts.map((c): CampaignOutcome => {
    const costPerAttendee: CostPerAttendee = notModelled.has(c.campaignId)
      ? { status: "not_modelled", value: null }
      : c.attendees === 0
        ? { status: "no_attendees", value: null }
        : { status: "ok", value: c.spendInr / c.attendees };
    return { ...c, attendeesPerRegistrant: c.registrants === 0 ? null : c.attendees / c.registrants, costPerAttendee };
  });
  return { campaigns, ...totals };
}

export function computeCampaignOutcomes(tables: OutcomeTables, options: OutcomeOptions = {}): DatasetOutcomes {
  const external = new Set(
    tables.people.filter((p) => p.person_type === ATTENDEE_RULE.personType).map((p) => text(p, "person_id")),
  );
  const attendees = new Set(
    tables.checkins
      .filter((c) => c.result === ATTENDEE_RULE.result && c.verification === ATTENDEE_RULE.verification)
      .map((c) => text(c, "person_id"))
      .filter((id) => external.has(id)),
  );

  // First registration per external person.
  const firstRegistration = new Map<string, { at: number; id: string; campaignId: string }>();
  for (const r of tables.registrations) {
    const personId = text(r, "person_id");
    if (!external.has(personId)) continue;
    const at = Date.parse(text(r, "registered_at"));
    const id = text(r, "registration_id");
    const current = firstRegistration.get(personId);
    if (!current || at < current.at || (at === current.at && id < current.id)) {
      firstRegistration.set(personId, { at, id, campaignId: text(r, "campaign_id") });
    }
  }

  const counts = new Map<string, CampaignCounts>(
    tables.campaigns.map((c) => {
      const campaignId = text(c, "campaign_id");
      return [campaignId, { campaignId, registrants: 0, attendees: 0, spendInr: 0 }];
    }),
  );
  const countsFor = (campaignId: string) => {
    let entry = counts.get(campaignId);
    if (!entry) counts.set(campaignId, (entry = { campaignId, registrants: 0, attendees: 0, spendInr: 0 }));
    return entry;
  };
  for (const [personId, reg] of firstRegistration) {
    const entry = countsFor(reg.campaignId);
    entry.registrants++;
    if (attendees.has(personId)) entry.attendees++;
  }
  for (const d of tables.dailyMarketing) {
    const spend = d.marketing_spend_inr;
    if (typeof spend === "number") countsFor(text(d, "campaign_id")).spendInr += spend;
  }

  let unattributed = 0;
  for (const id of attendees) if (!firstRegistration.has(id)) unattributed++;

  const sorted = [...counts.values()].sort((a, b) => (a.campaignId < b.campaignId ? -1 : a.campaignId > b.campaignId ? 1 : 0));
  return outcomesFromCounts(sorted, { attendees: attendees.size, unattributedAttendees: unattributed }, options);
}

/**
 * The same counts in SQL. One row per campaign (campaign_id, registrants,
 * attendees, spend_inr), each also carrying the dataset totals
 * (total_attendees, unattributed_attendees).
 */
export function campaignOutcomesSql(datasetId: string): string {
  const ds = sqlLiteral(datasetId);
  const rule = ATTENDEE_RULE;
  return `-- metrics:campaign-outcomes
with external as (
  select person_id from public.people where dataset_id = ${ds} and person_type = ${sqlLiteral(rule.personType)}
), attendees as (
  select distinct c.person_id
    from public.checkins c join external e using (person_id)
   where c.dataset_id = ${ds} and c.result = ${sqlLiteral(rule.result)} and c.verification = ${sqlLiteral(rule.verification)}
), first_registration as (
  select distinct on (r.person_id) r.person_id, r.campaign_id
    from public.registrations r join external e using (person_id)
   where r.dataset_id = ${ds}
   order by r.person_id, r.registered_at, r.registration_id
), per_campaign as (
  select f.campaign_id, count(*) as registrants, count(a.person_id) as attendees
    from first_registration f left join attendees a using (person_id)
   group by f.campaign_id
), spend as (
  select campaign_id, sum(marketing_spend_inr) as spend_inr
    from public.daily_marketing where dataset_id = ${ds} group by campaign_id
), ids as (
  select campaign_id from public.campaigns where dataset_id = ${ds}
  union select campaign_id from per_campaign
  union select campaign_id from spend
)
select ids.campaign_id,
       coalesce(p.registrants, 0)::int as registrants,
       coalesce(p.attendees, 0)::int as attendees,
       coalesce(s.spend_inr, 0)::bigint as spend_inr,
       totals.total_attendees,
       totals.unattributed_attendees
  from ids
  cross join (
    select count(*)::int as total_attendees, (count(*) - count(f.person_id))::int as unattributed_attendees
      from attendees a left join first_registration f using (person_id)
  ) totals
  left join per_campaign p using (campaign_id)
  left join spend s using (campaign_id)
 order by ids.campaign_id collate "C"`;
}

export interface CampaignOutcomeSqlRow {
  campaign_id: string;
  registrants: number | string;
  attendees: number | string;
  spend_inr: number | string;
  total_attendees: number | string;
  unattributed_attendees: number | string;
}

export function outcomesFromSqlRows(rows: readonly CampaignOutcomeSqlRow[], options: OutcomeOptions = {}): DatasetOutcomes {
  const counts = rows.map((r) => ({
    campaignId: r.campaign_id,
    registrants: Number(r.registrants),
    attendees: Number(r.attendees),
    spendInr: Number(r.spend_inr),
  }));
  const totals = {
    attendees: rows.length ? Number(rows[0].total_attendees) : 0,
    unattributedAttendees: rows.length ? Number(rows[0].unattributed_attendees) : 0,
  };
  return outcomesFromCounts(counts, totals, options);
}
