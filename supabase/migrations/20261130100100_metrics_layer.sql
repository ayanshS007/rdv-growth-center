-- Stage 4 (part 2): the metrics layer. Every page and the Copilot read
-- numbers from these functions, so every number can be explained.
--
-- * Aggregation happens here, in the database. Plain functions only (no
--   materialized views), so an edit shows up in the next call.
-- * Entry points are public.metrics_*(p_dataset_id, p_from, p_to,
--   p_campaign_id) and return one JSON document:
--     { metric, dataset_id, is_simulated, from, to, campaign_id,
--       values, inputs, method, notes }
--   `inputs` holds the raw counts behind every ratio; `method` says how they
--   were computed. TypeScript wrappers: src/lib/metrics/engine.ts.
-- * Helpers live in schema `metrics`, which PostgREST does not expose. Only
--   service_role (the secret key) can call any of it.
--
-- Definitions (docs/data_dictionary.md, the workbook's Read me):
-- * Dates are days in the dataset's time zone (event.timezone, IST). `to`
--   means the END of that day; nothing after it is used. Null from/to = the
--   dataset's history_start/history_end.
-- * External = people.person_type 'external'. Only external people count.
-- * Identified = an external person whose first touch is a campaign
--   (first_touch_source 'campaign', first_campaign_id set), counted on
--   first_seen_at, attributed to first_campaign_id.
-- * Registered = an external person whose FIRST registration (registered_at,
--   then registration_id) falls in the range, attributed to that
--   registration's campaign. A second registration is not a new person.
-- * Confirmed = a registered person (as above) whose latest registration
--   status at the end of `to` is 'confirmed' (latest effective_at, then
--   history_id).
-- * Attended = a registered person (as above) with an admitted + verified
--   check-in at or before the end of `to`, counted once.
-- * Unique external visitors = external people with an admitted + verified
--   check-in inside the range, counted once. Walk-ins (no registration) are
--   visitors but never attributed to a campaign.
-- * Show-up rate = attended / confirmed. Cost per attendee = spend /
--   attended; null with reason "not modelled" when the campaign's spend is
--   not modelled (campaign_plans.spend_modelled = false), never 0.
-- * Impressions, clicks, sessions and starts are anonymous daily counts.
--   A rate from them to a person count is labelled "not a per-person rate".

create schema if not exists metrics;
comment on schema metrics is 'Helpers of the metrics layer (not exposed through the API). Entry points are public.metrics_*.';
revoke all on schema metrics from public, anon, authenticated;
grant usage on schema metrics to service_role;

-- Window ------------------------------------------------------------------------------

create type metrics.win as (
  dataset_id       text,
  is_simulated     boolean,
  tz               text,
  from_date        date,
  to_date          date,
  from_ts          timestamptz,
  to_ts            timestamptz,
  history_start    date,
  history_end      date,
  event_start_date date,
  event_end_date   date
);

-- Resolves a dataset's date range: defaults, validation, and the timestamps
-- that bound it (from = start of from_date, to = end of to_date, exclusive).
create or replace function metrics.resolve_window(p_dataset_id text, p_from date, p_to date, p_campaign_id text default null)
returns metrics.win
language plpgsql
stable
set search_path = ''
as $$
declare
  w metrics.win;
  e record;
begin
  select ev.*, d.is_simulated as ds_simulated into e
    from public.event ev join public.datasets d using (dataset_id)
   where ev.dataset_id = p_dataset_id;
  if not found then
    raise exception 'Unknown dataset "%" (it has no event row)', p_dataset_id using errcode = '22023';
  end if;
  if p_campaign_id is not null and not exists (
    select 1 from public.campaigns c where c.dataset_id = p_dataset_id and c.campaign_id = p_campaign_id) then
    raise exception 'Unknown campaign "%" in dataset "%"', p_campaign_id, p_dataset_id using errcode = '22023';
  end if;

  w.dataset_id := p_dataset_id;
  w.is_simulated := e.ds_simulated;
  w.tz := e.timezone;
  w.history_start := e.history_start;
  w.history_end := e.history_end;
  w.from_date := coalesce(p_from, e.history_start);
  w.to_date := coalesce(p_to, e.history_end);
  if w.from_date > w.to_date then
    raise exception 'The range starts (%) after it ends (%)', w.from_date, w.to_date using errcode = '22023';
  end if;
  w.from_ts := w.from_date::timestamp at time zone e.timezone;
  w.to_ts := (w.to_date + 1)::timestamp at time zone e.timezone;
  w.event_start_date := (e.event_starts_at at time zone e.timezone)::date;
  w.event_end_date := (e.event_ends_at at time zone e.timezone)::date;
  return w;
end;
$$;

-- Small helpers ------------------------------------------------------------------------

-- n / d rounded, or null when d is 0 or null.
create or replace function metrics.ratio(p_num numeric, p_den numeric, p_digits integer default 6)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case when p_num is null or p_den is null or p_den = 0 then null else round(p_num / p_den, p_digits) end;
$$;

-- The JSON document every entry point returns.
create or replace function metrics.envelope(
  p_metric text, w metrics.win, p_campaign_id text, p_values jsonb, p_inputs jsonb, p_method text, p_notes jsonb default '[]')
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'metric', p_metric,
    'dataset_id', w.dataset_id,
    'is_simulated', w.is_simulated,
    'from', w.from_date,
    'to', w.to_date,
    'campaign_id', p_campaign_id,
    'values', p_values,
    'inputs', p_inputs,
    'method', p_method,
    'notes', coalesce(p_notes, '[]'::jsonb));
$$;

-- Threshold rule: scale when the value is at or better than scale_at; stop
-- when it is at or worse than stop_at; change when it is worse than
-- change_at; otherwise watch (better than change_at, not yet at scale_at).
-- "Better" follows the direction. A null bound is skipped.
create or replace function metrics.classify_threshold(
  p_value numeric, p_direction text, p_scale_at numeric, p_change_at numeric, p_stop_at numeric)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_value is null then null
    when p_direction = 'higher_is_better' then case
      when p_scale_at is not null and p_value >= p_scale_at then 'scale'
      when p_stop_at is not null and p_value <= p_stop_at then 'stop'
      when p_change_at is not null and p_value < p_change_at then 'change'
      else 'watch' end
    when p_direction = 'lower_is_better' then case
      when p_scale_at is not null and p_value <= p_scale_at then 'scale'
      when p_stop_at is not null and p_value >= p_stop_at then 'stop'
      when p_change_at is not null and p_value > p_change_at then 'change'
      else 'watch' end
  end;
$$;

-- Run-rate and trend projections of a daily series.
-- * run_rate: actual + mean(daily) x days_remaining.
-- * trend: least-squares line through the daily values (day 1..n), extended
--   over the remaining days (each day floored at 0), added to the actual.
create or replace function metrics.project_series(p_actual numeric, p_daily numeric[], p_days_remaining integer)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  n integer := coalesce(cardinality(p_daily), 0);
  sum_y numeric := 0;
  sum_ty numeric := 0;
  sum_t numeric;
  sum_tt numeric;
  slope numeric := 0;
  intercept numeric := 0;
  mean_y numeric;
  future numeric := 0;
  t integer;
begin
  if n = 0 then
    return jsonb_build_object('run_rate', null, 'trend', null);
  end if;
  for t in 1..n loop
    sum_y := sum_y + coalesce(p_daily[t], 0);
    sum_ty := sum_ty + t * coalesce(p_daily[t], 0);
  end loop;
  sum_t := n * (n + 1) / 2.0;
  sum_tt := n * (n + 1) * (2 * n + 1) / 6.0;
  mean_y := sum_y / n;
  if n >= 2 then
    slope := (n * sum_ty - sum_t * sum_y) / (n * sum_tt - sum_t * sum_t);
  end if;
  intercept := (sum_y - slope * sum_t) / n;
  for t in (n + 1)..(n + greatest(p_days_remaining, 0)) loop
    future := future + greatest(0, intercept + slope * t);
  end loop;
  return jsonb_build_object(
    'run_rate', jsonb_build_object(
      'daily_rate', round(mean_y, 4),
      'projected', round(p_actual + mean_y * greatest(p_days_remaining, 0), 2)),
    'trend', jsonb_build_object(
      'slope_per_day', round(slope, 4),
      'intercept', round(intercept, 4),
      'next_day_rate', round(greatest(0, intercept + slope * (n + 1)), 4),
      'projected', round(p_actual + future, 2)));
end;
$$;

-- Core counts ---------------------------------------------------------------------------

-- Per campaign, for one range: anonymous daily counts and spend inside the
-- range, identified and registered people whose stage happened inside the
-- range, and the registered people's state at the end of the range
-- (confirmed, attended). Every campaign of the dataset gets a row.
create or replace function metrics.campaign_counts(p_dataset_id text, p_from date, p_to date)
returns table (
  campaign_id text,
  spend_inr   bigint,
  impressions bigint,
  clicks      bigint,
  reach       bigint,
  sessions    bigint,
  starts      bigint,
  identified  bigint,
  registered  bigint,
  confirmed   bigint,
  attended    bigint)
language sql
stable
set search_path = ''
set work_mem = '32MB'
set enable_nestloop = off
as $$
  with w as (
    select (p_from::timestamp at time zone e.timezone) as from_ts,
           ((p_to + 1)::timestamp at time zone e.timezone) as to_ts
      from public.event e where e.dataset_id = p_dataset_id
  ), ext as (
    select p.person_id, p.first_campaign_id, p.first_touch_source, p.first_seen_at
      from public.people p
     where p.dataset_id = p_dataset_id and p.person_type = 'external'
  ), first_reg as (
    select distinct on (r.person_id) r.person_id, r.campaign_id, r.registered_at
      from public.registrations r
      join ext on ext.person_id = r.person_id
     where r.dataset_id = p_dataset_id and r.registered_at < (select to_ts from w)
     order by r.person_id, r.registered_at, r.registration_id
  ), cohort as (
    select f.person_id, f.campaign_id from first_reg f where f.registered_at >= (select from_ts from w)
  ), latest as (
    select distinct on (h.registration_id) h.person_id, h.status
      from public.registration_history h
     where h.dataset_id = p_dataset_id and h.effective_at < (select to_ts from w)
     order by h.registration_id, h.effective_at desc, h.history_id desc
  ), confirmed as (
    select distinct l.person_id from latest l where l.status = 'confirmed'
  ), attended as (
    select distinct c.person_id
      from public.checkins c
     where c.dataset_id = p_dataset_id and c.result = 'admitted' and c.verification = 'verified'
       and c.occurred_at < (select to_ts from w)
  ), person_counts as (
    select co.campaign_id, count(*) as registered, count(cf.person_id) as confirmed, count(a.person_id) as attended
      from cohort co
      left join confirmed cf on cf.person_id = co.person_id
      left join attended a on a.person_id = co.person_id
     group by co.campaign_id
  ), identified as (
    select e.first_campaign_id as campaign_id, count(*) as identified
      from ext e
     where e.first_touch_source = 'campaign' and e.first_campaign_id is not null
       and e.first_seen_at >= (select from_ts from w) and e.first_seen_at < (select to_ts from w)
     group by e.first_campaign_id
  ), daily as (
    select d.campaign_id,
           sum(d.marketing_spend_inr) as spend_inr, sum(d.impressions) as impressions, sum(d.clicks) as clicks,
           sum(d.reported_reach) as reach, sum(d.landing_page_sessions) as sessions, sum(d.registration_starts) as starts
      from public.daily_marketing d
     where d.dataset_id = p_dataset_id and d.activity_date between p_from and p_to
     group by d.campaign_id
  ), ids as (
    select c.campaign_id from public.campaigns c where c.dataset_id = p_dataset_id
    union select pc.campaign_id from person_counts pc
    union select i.campaign_id from identified i
    union select d.campaign_id from daily d
  )
  select ids.campaign_id,
         coalesce(d.spend_inr, 0)::bigint, coalesce(d.impressions, 0)::bigint, coalesce(d.clicks, 0)::bigint,
         coalesce(d.reach, 0)::bigint, coalesce(d.sessions, 0)::bigint, coalesce(d.starts, 0)::bigint,
         coalesce(i.identified, 0)::bigint, coalesce(pc.registered, 0)::bigint,
         coalesce(pc.confirmed, 0)::bigint, coalesce(pc.attended, 0)::bigint
    from ids
    left join daily d on d.campaign_id = ids.campaign_id
    left join identified i on i.campaign_id = ids.campaign_id
    left join person_counts pc on pc.campaign_id = ids.campaign_id;
$$;

-- campaign_counts plus labels, plans and the ratios every page uses.
create or replace function metrics.campaign_metrics(p_dataset_id text, p_from date, p_to date)
returns table (
  campaign_id               text,
  campaign_name             text,
  channel                   text,
  kind                      text,
  spend_modelled            boolean,
  plan_basis                text,
  planned_attendees         integer,
  planned_spend_inr         bigint,
  spend_inr                 bigint,
  impressions               bigint,
  clicks                    bigint,
  reach                     bigint,
  sessions                  bigint,
  starts                    bigint,
  identified                bigint,
  registered                bigint,
  confirmed                 bigint,
  attended                  bigint,
  ctr                       numeric,
  cost_per_registration     numeric,
  cost_per_attendee         numeric,
  cost_status               text,
  show_up_rate              numeric,
  attended_per_registration numeric,
  registration_rate         numeric,
  confirmation_rate         numeric)
language sql
stable
set search_path = ''
set work_mem = '32MB'
set enable_nestloop = off
as $$
  select k.campaign_id, c.campaign_name, c.channel, cp.kind, coalesce(cp.spend_modelled, true), cp.basis,
         cp.planned_attendees, cp.planned_spend_inr,
         k.spend_inr, k.impressions, k.clicks, k.reach, k.sessions, k.starts,
         k.identified, k.registered, k.confirmed, k.attended,
         metrics.ratio(k.clicks, k.impressions),
         case when coalesce(cp.spend_modelled, true) then metrics.ratio(k.spend_inr, k.registered, 2) end,
         case when coalesce(cp.spend_modelled, true) then metrics.ratio(k.spend_inr, k.attended, 2) end,
         case when not coalesce(cp.spend_modelled, true) then 'not_modelled'
              when k.attended = 0 then 'no_attendees'
              else 'ok' end,
         metrics.ratio(k.attended, k.confirmed),
         metrics.ratio(k.attended, k.registered),
         metrics.ratio(k.registered, k.identified),
         metrics.ratio(k.confirmed, k.registered)
    from metrics.campaign_counts(p_dataset_id, p_from, p_to) k
    left join public.campaigns c on c.dataset_id = p_dataset_id and c.campaign_id = k.campaign_id
    left join public.campaign_plans cp on cp.dataset_id = p_dataset_id and cp.campaign_id = k.campaign_id;
$$;

-- Visits inside the range: one row per external person and day with an
-- admitted + verified check-in, with the campaign the person is attributed to
-- (first registration at or before the end of the range; null = walk-in).
-- Unique visitors = distinct person_id; per day = group by day.
create or replace function metrics.visits(p_dataset_id text, p_from date, p_to date)
returns table (person_id text, day date, campaign_id text)
language sql
stable
set search_path = ''
set work_mem = '32MB'
set enable_nestloop = off
as $$
  with w as (
    select e.timezone as tz,
           (p_from::timestamp at time zone e.timezone) as from_ts,
           ((p_to + 1)::timestamp at time zone e.timezone) as to_ts
      from public.event e where e.dataset_id = p_dataset_id
  ), ext as (
    select p.person_id from public.people p where p.dataset_id = p_dataset_id and p.person_type = 'external'
  ), v as (
    select distinct c.person_id, (c.occurred_at at time zone (select tz from w))::date as day
      from public.checkins c
      join ext on ext.person_id = c.person_id
     where c.dataset_id = p_dataset_id and c.result = 'admitted' and c.verification = 'verified'
       and c.occurred_at >= (select from_ts from w) and c.occurred_at < (select to_ts from w)
  ), first_reg as (
    select distinct on (r.person_id) r.person_id, r.campaign_id
      from public.registrations r
     where r.dataset_id = p_dataset_id and r.registered_at < (select to_ts from w)
     order by r.person_id, r.registered_at, r.registration_id
  )
  select v.person_id, v.day, f.campaign_id
    from v left join first_reg f on f.person_id = v.person_id;
$$;

-- New people and spend per day and campaign, from the start of the records
-- to the end of p_to: identified (first seen), registered (first
-- registration), new unique visitors (first verified admission; campaign null
-- = walk-in) and spend. Running sums give the cumulative "as of" values.
create or replace function metrics.daily_flows(p_dataset_id text, p_to date)
returns table (day date, campaign_id text, identified bigint, registered bigint, new_visitors bigint, spend_inr bigint)
language sql
stable
set search_path = ''
set work_mem = '32MB'
set enable_nestloop = off
as $$
  with w as (
    select e.timezone as tz, ((p_to + 1)::timestamp at time zone e.timezone) as to_ts
      from public.event e where e.dataset_id = p_dataset_id
  ), ext as (
    select p.person_id, p.first_campaign_id, p.first_touch_source, p.first_seen_at
      from public.people p
     where p.dataset_id = p_dataset_id and p.person_type = 'external'
  ), first_reg as (
    select distinct on (r.person_id) r.person_id, r.campaign_id, r.registered_at
      from public.registrations r
      join ext on ext.person_id = r.person_id
     where r.dataset_id = p_dataset_id and r.registered_at < (select to_ts from w)
     order by r.person_id, r.registered_at, r.registration_id
  ), first_visit as (
    select c.person_id, min(c.occurred_at) as at
      from public.checkins c
      join ext on ext.person_id = c.person_id
     where c.dataset_id = p_dataset_id and c.result = 'admitted' and c.verification = 'verified'
       and c.occurred_at < (select to_ts from w)
     group by c.person_id
  ), flows as (
    select (e.first_seen_at at time zone (select tz from w))::date as day, e.first_campaign_id as campaign_id,
           1 as identified, 0 as registered, 0 as new_visitors, 0::bigint as spend_inr
      from ext e
     where e.first_touch_source = 'campaign' and e.first_campaign_id is not null
       and e.first_seen_at < (select to_ts from w)
    union all
    select (f.registered_at at time zone (select tz from w))::date, f.campaign_id, 0, 1, 0, 0
      from first_reg f
    union all
    select (v.at at time zone (select tz from w))::date, f.campaign_id, 0, 0, 1, 0
      from first_visit v left join first_reg f on f.person_id = v.person_id
    union all
    select d.activity_date, d.campaign_id, 0, 0, 0, coalesce(d.marketing_spend_inr, 0)
      from public.daily_marketing d
     where d.dataset_id = p_dataset_id and d.activity_date <= p_to
  )
  select f.day, f.campaign_id, sum(f.identified)::bigint, sum(f.registered)::bigint,
         sum(f.new_visitors)::bigint, sum(f.spend_inr)::bigint
    from flows f
   group by f.day, f.campaign_id;
$$;

-- The target version in force at the end of each day.
create or replace function metrics.target_in_force(p_dataset_id text, p_day date)
returns setof public.targets
language sql
stable
set search_path = ''
as $$
  select t.*
    from public.targets t, public.event e
   where t.dataset_id = p_dataset_id and e.dataset_id = p_dataset_id
     and t.effective_at < ((p_day + 1)::timestamp at time zone e.timezone)
   order by t.effective_at desc
   limit 1;
$$;

-- 1. Funnel ------------------------------------------------------------------------------

create or replace function public.metrics_funnel(
  p_dataset_id text, p_from date default null, p_to date default null, p_campaign_id text default null)
returns jsonb
language plpgsql
stable
set search_path = ''
set work_mem = '32MB'
set enable_nestloop = off
as $$
declare
  w metrics.win := metrics.resolve_window(p_dataset_id, p_from, p_to, p_campaign_id);
  k record;
  v_unmodelled jsonb;
  v_stages jsonb;
  v_visitors jsonb;
begin
  select coalesce(sum(m.spend_inr), 0) as spend_inr,
         coalesce(sum(m.impressions), 0) as impressions, coalesce(sum(m.clicks), 0) as clicks,
         coalesce(sum(m.reach), 0) as reach, coalesce(sum(m.sessions), 0) as sessions,
         coalesce(sum(m.starts), 0) as starts, coalesce(sum(m.identified), 0) as identified,
         coalesce(sum(m.registered), 0) as registered, coalesce(sum(m.confirmed), 0) as confirmed,
         coalesce(sum(m.attended), 0) as attended,
         coalesce(sum(m.spend_inr) filter (where m.spend_modelled), 0) as modelled_spend_inr,
         coalesce(sum(m.attended) filter (where m.spend_modelled), 0) as modelled_attended,
         coalesce(sum(m.registered) filter (where m.spend_modelled), 0) as modelled_registered,
         coalesce(jsonb_agg(m.campaign_id order by m.campaign_id) filter (where not m.spend_modelled), '[]') as unmodelled
    into k
    from metrics.campaign_metrics(p_dataset_id, w.from_date, w.to_date) m
   where p_campaign_id is null or m.campaign_id = p_campaign_id;

  with s(ord, stage, label, unit, n) as (
    values (1, 'impressions', 'Impressions', 'anonymous daily count', k.impressions),
           (2, 'clicks', 'Clicks', 'anonymous daily count', k.clicks),
           (3, 'sessions', 'Landing-page sessions', 'anonymous daily count', k.sessions),
           (4, 'starts', 'Registration starts', 'anonymous daily count', k.starts),
           (5, 'identified', 'Identified people', 'people', k.identified),
           (6, 'registered', 'Registered', 'people', k.registered),
           (7, 'confirmed', 'Confirmed', 'people', k.confirmed),
           (8, 'attended', 'Attended', 'people', k.attended)
  ), lagged as (
    select s.*, lag(s.n) over (order by s.ord) as prev, lag(s.unit) over (order by s.ord) as prev_unit from s
  )
  select jsonb_agg(jsonb_build_object(
           'stage', l.stage, 'label', l.label, 'unit', l.unit, 'count', l.n,
           'conversion_from_previous', metrics.ratio(l.n, l.prev),
           'drop_off_count', l.prev - l.n,
           'drop_off_rate', case when l.prev > 0 then round(1 - l.n::numeric / l.prev, 6) end,
           'rate_kind', case
             when l.prev is null then null
             when l.prev_unit <> 'people' and l.unit = 'people' then 'not_per_person'
             when l.unit <> 'people' then 'anonymous'
             else 'per_person' end,
           'rate_label', case
             when l.prev is null then null
             when l.prev_unit <> 'people' and l.unit = 'people' then 'not a per-person rate (anonymous form starts to identified people)'
             when l.unit <> 'people' then 'ratio of anonymous counts'
             when l.stage = 'attended' then 'show-up rate (attended / confirmed)'
             else 'per-person rate' end)
         order by l.ord)
    into v_stages
    from lagged l;

  if p_campaign_id is null then
    with v as (
      select * from metrics.visits(p_dataset_id, w.from_date, w.to_date)
    ), d as (
      select v.day, count(*) as n, count(*) filter (where v.campaign_id is null) as walk_ins from v group by v.day
    )
    select jsonb_build_object(
             'unique_external_visitors', (select count(distinct v.person_id) from v),
             'attributed_visitors', (select count(distinct v.person_id) from v where v.campaign_id is not null),
             'walk_ins', (select count(distinct v.person_id) from v where v.campaign_id is null),
             'by_day', (select coalesce(jsonb_agg(jsonb_build_object('date', d.day, 'unique_external_visitors', d.n,
                                                                     'walk_ins', d.walk_ins) order by d.day), '[]')
                          from d))
      into v_visitors;
  else
    select jsonb_build_object(
             'unique_external_visitors', null,
             'attributed_visitors', count(distinct v.person_id),
             'walk_ins', null,
             'by_day', '[]'::jsonb)
      into v_visitors
      from metrics.visits(p_dataset_id, w.from_date, w.to_date) v
     where v.campaign_id = p_campaign_id;
  end if;

  return metrics.envelope(
    'funnel', w, p_campaign_id,
    jsonb_build_object(
      'stages', v_stages,
      'visitors', v_visitors,
      'spend_inr', k.spend_inr,
      'unmodelled_spend_campaigns', k.unmodelled,
      'show_up_rate', metrics.ratio(k.attended, k.confirmed),
      'cost_per_attendee', case when jsonb_array_length(k.unmodelled) = 0 then metrics.ratio(k.spend_inr, k.attended, 2) end,
      'cost_per_attendee_status', case when jsonb_array_length(k.unmodelled) > 0 then 'not_modelled'
                                       when k.attended = 0 then 'no_attendees' else 'ok' end,
      'modelled_cost_per_attendee', metrics.ratio(k.modelled_spend_inr, k.modelled_attended, 2)),
    jsonb_build_object(
      'impressions', k.impressions, 'clicks', k.clicks, 'reported_reach', k.reach, 'sessions', k.sessions,
      'starts', k.starts, 'identified', k.identified, 'registered', k.registered, 'confirmed', k.confirmed,
      'attended', k.attended, 'spend_inr', k.spend_inr,
      'modelled_spend_inr', k.modelled_spend_inr, 'modelled_attended', k.modelled_attended,
      'window_start', w.from_ts, 'window_end_exclusive', w.to_ts, 'time_zone', w.tz),
    'Anonymous counts (impressions, clicks, landing-page sessions, registration starts) and spend are summed from '
    'daily_marketing over activity dates in the range. Identified = external people whose first touch is a campaign, '
    'first seen in the range. Registered = external people whose first registration is in the range (attributed to its '
    'campaign). Confirmed = those registered people whose latest registration status at the end of the range is '
    'confirmed. Attended = those registered people with an admitted + verified check-in by the end of the range, counted '
    'once. Unique external visitors = external people with an admitted + verified check-in inside the range, counted once; '
    'walk-ins are visitors without a registration and are never attributed to a campaign. Conversion = stage / previous '
    'stage; drop-off = 1 - conversion.',
    case when p_campaign_id is null then '[]'::jsonb
         else '["Walk-ins and total visitors are not attributed to campaigns, so they are shown only for the whole dataset."]'::jsonb end
    || case when jsonb_array_length(k.unmodelled) > 0
            then jsonb_build_array(format('Spend of %s is not modelled (recorded as 0), so the total cost per attendee is not modelled; modelled_cost_per_attendee uses only campaigns whose spend is modelled.',
                                          (select string_agg(x, ', ') from jsonb_array_elements_text(k.unmodelled) x)))
            else '[]'::jsonb end);
end;
$$;

-- 2. Per campaign --------------------------------------------------------------------------

create or replace function public.metrics_campaigns(
  p_dataset_id text, p_from date default null, p_to date default null, p_campaign_id text default null)
returns jsonb
language plpgsql
stable
set search_path = ''
set work_mem = '32MB'
set enable_nestloop = off
as $$
declare
  w metrics.win := metrics.resolve_window(p_dataset_id, p_from, p_to, p_campaign_id);
  v_rows jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
           'campaign_id', m.campaign_id,
           'campaign_name', m.campaign_name,
           'channel', m.channel,
           'kind', m.kind,
           'spend_inr', m.spend_inr,
           'spend_modelled', m.spend_modelled,
           'impressions', m.impressions,
           'clicks', m.clicks,
           'ctr', m.ctr,
           'sessions', m.sessions,
           'starts', m.starts,
           'identified', m.identified,
           'registered', m.registered,
           'confirmed', m.confirmed,
           'attended', m.attended,
           'cost_per_registration', jsonb_build_object(
             'value', m.cost_per_registration,
             'status', case when not m.spend_modelled then 'not_modelled' when m.registered = 0 then 'no_registrations' else 'ok' end,
             'reason', case when not m.spend_modelled then 'not modelled' when m.registered = 0 then 'no registrations' end),
           'cost_per_attendee', jsonb_build_object(
             'value', m.cost_per_attendee,
             'status', m.cost_status,
             'reason', case m.cost_status when 'not_modelled' then 'not modelled' when 'no_attendees' then 'no attendees' end),
           'show_up_rate', m.show_up_rate,
           'attended_per_registration', m.attended_per_registration,
           'registration_rate', m.registration_rate,
           'confirmation_rate', m.confirmation_rate,
           'plan', case when m.planned_attendees is null and m.planned_spend_inr is null and m.kind is null then null
                   else jsonb_build_object(
                     'planned_attendees', m.planned_attendees,
                     'attended_vs_plan', metrics.ratio(m.attended, m.planned_attendees),
                     'planned_spend_inr', m.planned_spend_inr,
                     'spend_vs_plan', metrics.ratio(m.spend_inr, m.planned_spend_inr),
                     'basis', m.plan_basis) end)
         order by m.campaign_id collate "C"), '[]')
    into v_rows
    from metrics.campaign_metrics(p_dataset_id, w.from_date, w.to_date) m
   where p_campaign_id is null or m.campaign_id = p_campaign_id;

  return metrics.envelope(
    'campaigns', w, p_campaign_id,
    jsonb_build_object('campaigns', v_rows),
    jsonb_build_object('window_start', w.from_ts, 'window_end_exclusive', w.to_ts, 'time_zone', w.tz,
                       'counts', 'every count, per campaign, is in values.campaigns'),
    'Per campaign, with the funnel''s definitions. CTR = clicks / impressions (anonymous counts). Cost per registration = '
    'spend / registered; cost per attendee = spend / attended; both are null with reason "not modelled" when the '
    'campaign''s spend is not modelled (campaign_plans.spend_modelled = false), never 0. Show-up rate = attended / '
    'confirmed. attended_per_registration = attended / registered. registration_rate = registered / identified (people '
    'registered in the range over people first identified in the range). Identified people are attributed to their first '
    'campaign; registered, confirmed and attended people to their first registration''s campaign. plan holds the '
    'campaign''s own plan where one exists (campaign_plans), with attended and spend as a share of it.');
end;
$$;

-- 3. Targets vs actuals and budget pacing ----------------------------------------------------

create or replace function public.metrics_targets(
  p_dataset_id text, p_from date default null, p_to date default null, p_campaign_id text default null)
returns jsonb
language plpgsql
stable
set search_path = ''
set work_mem = '32MB'
set enable_nestloop = off
as $$
declare
  w metrics.win := metrics.resolve_window(p_dataset_id, p_from, p_to, p_campaign_id);
  v_plan_start date;
  v_plan_end date;
  v_campaign_budget bigint;
  v_daily jsonb;
  v_last jsonb;
  v_summary jsonb;
  v_pacing jsonb;
  v_versions jsonb;
begin
  -- Linear spend plan: the budget spread evenly over the campaigns' planned run
  -- (first planned start to last planned end), or one campaign's planned run.
  select min((c.planned_start_at at time zone w.tz)::date), max((c.planned_end_at at time zone w.tz)::date)
    into v_plan_start, v_plan_end
    from public.campaigns c
   where c.dataset_id = p_dataset_id and (p_campaign_id is null or c.campaign_id = p_campaign_id);
  if p_campaign_id is not null then
    select cp.planned_spend_inr into v_campaign_budget
      from public.campaign_plans cp
     where cp.dataset_id = p_dataset_id and cp.campaign_id = p_campaign_id and cp.spend_modelled;
  end if;

  with days as (
    select d::date as day from generate_series(w.history_start, w.to_date, interval '1 day') d
  ), flows as (
    select f.day, sum(f.identified) as identified, sum(f.registered) as registered,
           sum(f.new_visitors) as visitors, sum(f.spend_inr) as spend_inr
      from metrics.daily_flows(p_dataset_id, w.to_date) f
     where p_campaign_id is null or f.campaign_id = p_campaign_id
     group by f.day
  ), cumulative as (
    select days.day,
           sum(coalesce(f.identified, 0)) over (order by days.day) as identified,
           sum(coalesce(f.registered, 0)) over (order by days.day) as registered,
           sum(coalesce(f.visitors, 0)) over (order by days.day) as visitors,
           sum(coalesce(f.spend_inr, 0)) over (order by days.day) as spend_inr
      from days left join flows f on f.day = days.day
  ), with_targets as (
    select c.*, t.target_version, t.effective_at, t.identified_external_people_goal, t.registration_goal,
           t.unique_external_visitors_goal, t.marketing_budget_inr,
           case when p_campaign_id is null then t.marketing_budget_inr else v_campaign_budget end as budget_basis
      from cumulative c
      left join lateral metrics.target_in_force(p_dataset_id, c.day) t on true
  ), paced as (
    select wt.*,
           case when wt.budget_basis is null or v_plan_start is null then null
                else round(wt.budget_basis * least(1, greatest(0, (wt.day - v_plan_start + 1)::numeric
                                                               / (v_plan_end - v_plan_start + 1))), 2) end as plan_to_date
      from with_targets wt
  )
  select jsonb_agg(jsonb_build_object(
           'date', p.day,
           'target_version', case when p_campaign_id is null then p.target_version end,
           'identified', p.identified,
           'identified_goal', case when p_campaign_id is null then p.identified_external_people_goal end,
           'registered', p.registered,
           'registration_goal', case when p_campaign_id is null then p.registration_goal end,
           'unique_external_visitors', p.visitors,
           'unique_external_visitors_goal', case when p_campaign_id is null then p.unique_external_visitors_goal end,
           'spend_inr', p.spend_inr,
           'budget_inr', p.budget_basis,
           'plan_to_date_inr', p.plan_to_date)
         order by p.day) filter (where p.day >= w.from_date),
         (array_agg(to_jsonb(p) order by p.day desc))[1]
    into v_daily, v_last
    from paced p;

  if p_campaign_id is null then
    v_summary := jsonb_build_array(
      jsonb_build_object('metric', 'identified', 'label', 'Identified external people',
        'actual', (v_last ->> 'identified')::numeric,
        'target', (v_last ->> 'identified_external_people_goal')::numeric),
      jsonb_build_object('metric', 'registered', 'label', 'Registered external people',
        'actual', (v_last ->> 'registered')::numeric,
        'target', (v_last ->> 'registration_goal')::numeric),
      jsonb_build_object('metric', 'unique_external_visitors', 'label', 'Unique external visitors',
        'actual', (v_last ->> 'visitors')::numeric,
        'target', (v_last ->> 'unique_external_visitors_goal')::numeric),
      jsonb_build_object('metric', 'spend_inr', 'label', 'Marketing spend vs approved budget',
        'actual', (v_last ->> 'spend_inr')::numeric,
        'target', (v_last ->> 'marketing_budget_inr')::numeric));
    select jsonb_agg(x || jsonb_build_object(
             'attainment', metrics.ratio((x ->> 'actual')::numeric, (x ->> 'target')::numeric),
             'gap', (x ->> 'target')::numeric - (x ->> 'actual')::numeric))
      into v_summary
      from jsonb_array_elements(v_summary) x;
  end if;

  v_pacing := jsonb_build_object(
    'spend_to_date_inr', (v_last ->> 'spend_inr')::numeric,
    'budget_inr', (v_last ->> 'budget_basis')::numeric,
    'plan_to_date_inr', (v_last ->> 'plan_to_date')::numeric,
    'spend_vs_plan', metrics.ratio((v_last ->> 'spend_inr')::numeric, (v_last ->> 'plan_to_date')::numeric),
    'variance_inr', (v_last ->> 'spend_inr')::numeric - (v_last ->> 'plan_to_date')::numeric,
    'remaining_budget_inr', (v_last ->> 'budget_basis')::numeric - (v_last ->> 'spend_inr')::numeric,
    'spend_vs_budget', metrics.ratio((v_last ->> 'spend_inr')::numeric, (v_last ->> 'budget_basis')::numeric),
    'plan_start', v_plan_start,
    'plan_end', v_plan_end,
    'assumption', 'Plan to date assumes the budget is spent evenly from the first planned campaign start to the last planned campaign end.');

  select coalesce(jsonb_agg(jsonb_build_object(
           'target_version', t.target_version, 'effective_at', t.effective_at,
           'identified_external_people_goal', t.identified_external_people_goal,
           'registration_goal', t.registration_goal,
           'unique_external_visitors_goal', t.unique_external_visitors_goal,
           'marketing_budget_inr', t.marketing_budget_inr) order by t.effective_at), '[]')
    into v_versions
    from public.targets t
   where t.dataset_id = p_dataset_id and t.effective_at < w.to_ts;

  return metrics.envelope(
    'targets', w, p_campaign_id,
    jsonb_build_object(
      'as_of', w.to_date,
      'target_version', case when p_campaign_id is null then v_last ->> 'target_version' end,
      'target_effective_at', case when p_campaign_id is null then v_last -> 'effective_at' end,
      'summary', v_summary,
      'budget_pacing', v_pacing,
      'daily', coalesce(v_daily, '[]')),
    jsonb_build_object('target_versions', v_versions, 'records_start', w.history_start,
                       'campaign_planned_budget_inr', v_campaign_budget),
    'Targets are versioned: each date uses the latest targets row whose effective_at is before the end of that date. '
    'Actuals are cumulative from the start of the records to the end of each date (from only limits which dates are '
    'listed): identified = external people first identified by a campaign, registered = external people with a first '
    'registration, unique external visitors = external people with an admitted + verified check-in (walk-ins included), '
    'spend = net marketing spend. Attainment = actual / target; gap = target - actual. Budget pacing compares spend to '
    'date with a linear plan to date (an assumption).',
    case when p_campaign_id is not null
         then jsonb_build_array('Targets are set for the whole dataset, not per campaign: the goals are left out. Budget pacing uses the campaign''s own planned spend when campaign_plans has one.')
         else '[]'::jsonb end);
end;
$$;

-- 4. Projection to the event ------------------------------------------------------------------

create or replace function public.metrics_projection(
  p_dataset_id text, p_from date default null, p_to date default null, p_campaign_id text default null,
  p_show_up_rate numeric default null)
returns jsonb
language plpgsql
stable
set search_path = ''
set work_mem = '32MB'
set enable_nestloop = off
as $$
declare
  w metrics.win := metrics.resolve_window(p_dataset_id, p_from, p_to, p_campaign_id);
  c_lookback constant integer := 14;
  v_look_from date;
  v_days integer;
  v_remaining integer;
  v_target public.targets;
  v_now record;
  v_series record;
  v_items jsonb := '[]';
  v_proj jsonb;
  v_reg_proj jsonb;
  v_conf_ratio numeric;
  v_metric record;
begin
  select * into v_target from metrics.target_in_force(p_dataset_id, w.to_date);

  -- State at the end of the range (from the start of the records).
  select coalesce(sum(m.identified), 0) as identified, coalesce(sum(m.registered), 0) as registered,
         coalesce(sum(m.confirmed), 0) as confirmed, coalesce(sum(m.attended), 0) as attended,
         coalesce(sum(m.spend_inr), 0) as spend_inr
    into v_now
    from metrics.campaign_metrics(p_dataset_id, w.history_start, w.to_date) m
   where p_campaign_id is null or m.campaign_id = p_campaign_id;

  if w.to_date >= w.event_end_date then
    return metrics.envelope(
      'projection', w, p_campaign_id,
      jsonb_build_object(
        'status', 'actual',
        'horizon', w.event_end_date,
        'actuals', jsonb_build_object(
          'identified', v_now.identified, 'registered', v_now.registered, 'confirmed', v_now.confirmed,
          'attended', v_now.attended, 'spend_inr', v_now.spend_inr,
          'unique_external_visitors', case when p_campaign_id is null
            then (select count(distinct v.person_id) from metrics.visits(p_dataset_id, w.history_start, w.to_date) v) end)),
      jsonb_build_object('as_of', w.to_date, 'event_end', w.event_end_date),
      'The range ends on or after the event''s last day, so there is nothing to project: these are the actuals at the end '
      'of the range, from the start of the records.',
      jsonb_build_array(format('Actuals, not a projection: the event ended on %s.', w.event_end_date)));
  end if;

  v_look_from := greatest(w.history_start, w.to_date - (c_lookback - 1));
  v_days := w.to_date - v_look_from + 1;
  v_remaining := w.event_end_date - w.to_date;

  with days as (
    select d::date as day from generate_series(v_look_from, w.to_date, interval '1 day') d
  ), flows as (
    select f.day, sum(f.identified) as identified, sum(f.registered) as registered, sum(f.spend_inr) as spend_inr
      from metrics.daily_flows(p_dataset_id, w.to_date) f
     where f.day >= v_look_from and (p_campaign_id is null or f.campaign_id = p_campaign_id)
     group by f.day
  )
  select array_agg(coalesce(f.identified, 0)::numeric order by days.day) as identified,
         array_agg(coalesce(f.registered, 0)::numeric order by days.day) as registered,
         array_agg(coalesce(f.spend_inr, 0)::numeric order by days.day) as spend_inr
    into v_series
    from days left join flows f on f.day = days.day;

  for v_metric in
    select * from (values
      ('identified', 'Identified external people', v_now.identified::numeric, v_series.identified,
       case when p_campaign_id is null then v_target.identified_external_people_goal end),
      ('registered', 'Registered external people', v_now.registered::numeric, v_series.registered,
       case when p_campaign_id is null then v_target.registration_goal end),
      ('spend_inr', 'Marketing spend', v_now.spend_inr::numeric, v_series.spend_inr,
       case when p_campaign_id is null then v_target.marketing_budget_inr end)
    ) as m(metric, label, actual, daily, target)
  loop
    v_proj := metrics.project_series(v_metric.actual, v_metric.daily, v_remaining);
    if v_metric.metric = 'registered' then v_reg_proj := v_proj; end if;
    v_items := v_items || jsonb_build_object(
      'metric', v_metric.metric,
      'label', v_metric.label,
      'actual_to_date', v_metric.actual,
      'last_days', jsonb_build_object('days', v_days, 'from', v_look_from, 'to', w.to_date,
                                      'total', (select sum(x) from unnest(v_metric.daily) x), 'daily', to_jsonb(v_metric.daily)),
      'run_rate', v_proj -> 'run_rate',
      'trend', v_proj -> 'trend',
      'target', v_metric.target,
      'required_daily_pace', case when v_metric.target is not null and v_remaining > 0
                                  then round((v_metric.target - v_metric.actual) / v_remaining, 4) end,
      'pace_vs_required', case when v_metric.target is not null and v_remaining > 0 and v_metric.target > v_metric.actual
                               then metrics.ratio((v_proj -> 'run_rate' ->> 'daily_rate')::numeric,
                                                  (v_metric.target - v_metric.actual) / v_remaining) end,
      'run_rate_vs_target', metrics.ratio((v_proj -> 'run_rate' ->> 'projected')::numeric, v_metric.target),
      'trend_vs_target', metrics.ratio((v_proj -> 'trend' ->> 'projected')::numeric, v_metric.target));
  end loop;

  -- Confirmed: projected registrations x today's confirmed share (an assumption).
  v_conf_ratio := metrics.ratio(v_now.confirmed, v_now.registered);
  v_items := v_items || jsonb_build_object(
    'metric', 'confirmed',
    'label', 'Confirmed registrations',
    'actual_to_date', v_now.confirmed,
    'confirmed_share_of_registered', v_conf_ratio,
    'run_rate', jsonb_build_object('projected', round((v_reg_proj -> 'run_rate' ->> 'projected')::numeric * v_conf_ratio, 2)),
    'trend', jsonb_build_object('projected', round((v_reg_proj -> 'trend' ->> 'projected')::numeric * v_conf_ratio, 2)),
    'assumption', 'Projected registrations x the share of registered people confirmed at the end of the range.');

  -- Visitors: no attendance exists before the event, so only with a show-up assumption.
  v_items := v_items || jsonb_build_object(
    'metric', 'unique_external_visitors',
    'label', 'Unique external visitors',
    'target', case when p_campaign_id is null then v_target.unique_external_visitors_goal end,
    'run_rate', case when p_show_up_rate is not null then jsonb_build_object(
                  'projected', round((v_reg_proj -> 'run_rate' ->> 'projected')::numeric * v_conf_ratio * p_show_up_rate, 2)) end,
    'trend', case when p_show_up_rate is not null then jsonb_build_object(
               'projected', round((v_reg_proj -> 'trend' ->> 'projected')::numeric * v_conf_ratio * p_show_up_rate, 2)) end,
    'assumption', case when p_show_up_rate is not null
                       then format('Projected confirmed x an assumed show-up rate of %s (passed in); walk-ins are not projected.', p_show_up_rate) end,
    'reason', case when p_show_up_rate is null
                   then 'Not projected: there is no attendance before the event, so visitors need a show-up assumption (pass p_show_up_rate).' end);

  return metrics.envelope(
    'projection', w, p_campaign_id,
    jsonb_build_object(
      'status', 'projection',
      'as_of', w.to_date,
      'horizon', w.event_end_date,
      'days_remaining', v_remaining,
      'target_version', case when p_campaign_id is null then v_target.target_version end,
      'metrics', v_items),
    jsonb_build_object('lookback_days', v_days, 'lookback_from', v_look_from, 'lookback_to', w.to_date,
                       'state_at_end_of_range', to_jsonb(v_now), 'show_up_rate_assumption', p_show_up_rate),
    format('Projection to the end of the event''s last day (%s) as of the end of %s, using only records up to then. '
           'Run-rate: actual to date + the mean daily value of the last %s days x %s remaining days. Trend (pacing model): '
           'a least-squares line through the same %s daily values, extended over the remaining days (each day floored at 0) '
           'and added to the actual. Required daily pace = (target - actual) / remaining days; pace_vs_required = run-rate '
           'daily value / required pace. Targets are the version in force at the end of the range.',
           w.event_end_date, w.to_date, v_days, v_remaining, v_days),
    case when v_days < c_lookback
         then jsonb_build_array(format('Only %s days of records before the end of the range, not %s.', v_days, c_lookback))
         else '[]'::jsonb end
    || case when p_from is not null and p_from <> w.history_start
            then jsonb_build_array('The projection uses everything up to the end of the range; from is ignored.')
            else '[]'::jsonb end);
end;
$$;

-- 5. Week on week -------------------------------------------------------------------------------

create or replace function public.metrics_wow(
  p_dataset_id text, p_from date default null, p_to date default null, p_campaign_id text default null,
  p_metric text default 'registered')
returns jsonb
language plpgsql
stable
set search_path = ''
set work_mem = '32MB'
set enable_nestloop = off
as $$
declare
  w metrics.win := metrics.resolve_window(p_dataset_id, p_from, p_to, p_campaign_id);
  v_cur_from date := w.to_date - 6;
  v_prev_from date := w.to_date - 13;
  v_prev_to date := w.to_date - 7;
  c_people constant text[] := array['identified', 'registered', 'confirmed', 'attended'];
  c_metrics constant text[] := array['spend_inr', 'impressions', 'clicks', 'sessions', 'starts', 'identified',
                                     'registered', 'confirmed', 'attended', 'ctr', 'cost_per_registration'];
  v_rows jsonb;
  v_campaigns jsonb;
  v_totals jsonb;
  v_drivers jsonb;
  v_total_change numeric;
begin
  if p_metric is null or not (p_metric = any (c_metrics)) or p_metric in ('ctr', 'cost_per_registration') then
    raise exception 'p_metric must be one of spend_inr, impressions, clicks, sessions, starts, identified, registered, confirmed, attended (got "%")', p_metric
      using errcode = '22023';
  end if;

  -- One row per campaign and metric (previous week, current week).
  with prev as (select * from metrics.campaign_metrics(p_dataset_id, v_prev_from, v_prev_to)),
       cur as (select * from metrics.campaign_metrics(p_dataset_id, v_cur_from, w.to_date))
  select coalesce(jsonb_agg(jsonb_build_object(
           'campaign_id', c.campaign_id, 'campaign_name', c.campaign_name, 'spend_modelled', c.spend_modelled,
           'metric', x.metric, 'prev', x.prev, 'cur', x.cur)), '[]')
    into v_rows
    from cur c join prev p using (campaign_id)
   cross join lateral (values
     ('spend_inr', p.spend_inr::numeric, c.spend_inr::numeric),
     ('impressions', p.impressions, c.impressions),
     ('clicks', p.clicks, c.clicks),
     ('sessions', p.sessions, c.sessions),
     ('starts', p.starts, c.starts),
     ('identified', p.identified, c.identified),
     ('registered', p.registered, c.registered),
     ('confirmed', p.confirmed, c.confirmed),
     ('attended', p.attended, c.attended),
     ('ctr', p.ctr, c.ctr),
     ('cost_per_registration', p.cost_per_registration, c.cost_per_registration)
   ) as x(metric, prev, cur)
   where p_campaign_id is null or c.campaign_id = p_campaign_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'campaign_id', g.campaign_id, 'campaign_name', g.campaign_name, 'metrics', g.metrics)
         order by g.campaign_id collate "C"), '[]')
    into v_campaigns
    from (
      select r.campaign_id, r.campaign_name,
             jsonb_object_agg(r.metric, jsonb_build_object(
               'previous', r.prev, 'current', r.cur, 'change', r.cur - r.prev,
               'pct_change', metrics.ratio(r.cur - r.prev, r.prev))) as metrics
        from jsonb_to_recordset(v_rows) as r(campaign_id text, campaign_name text, spend_modelled boolean, metric text, prev numeric, cur numeric)
       group by r.campaign_id, r.campaign_name
    ) g;

  -- Totals: counts are summed; CTR and cost per registration are recomputed from the sums.
  with sums as (
    select r.metric, sum(r.prev) as prev, sum(r.cur) as cur
      from jsonb_to_recordset(v_rows) as r(campaign_id text, campaign_name text, spend_modelled boolean, metric text, prev numeric, cur numeric) where r.metric <> all (array['ctr', 'cost_per_registration'])
     group by r.metric
  ), derived as (
    select 'ctr' as metric,
           metrics.ratio((select prev from sums where metric = 'clicks'), (select prev from sums where metric = 'impressions')) as prev,
           metrics.ratio((select cur from sums where metric = 'clicks'), (select cur from sums where metric = 'impressions')) as cur
    union all
    select 'cost_per_registration',
           metrics.ratio((select sum(r.prev) from jsonb_to_recordset(v_rows) as r(campaign_id text, campaign_name text, spend_modelled boolean, metric text, prev numeric, cur numeric) where r.metric = 'spend_inr' and r.spend_modelled),
                         (select sum(r.prev) from jsonb_to_recordset(v_rows) as r(campaign_id text, campaign_name text, spend_modelled boolean, metric text, prev numeric, cur numeric) where r.metric = 'registered' and r.spend_modelled), 2),
           metrics.ratio((select sum(r.cur) from jsonb_to_recordset(v_rows) as r(campaign_id text, campaign_name text, spend_modelled boolean, metric text, prev numeric, cur numeric) where r.metric = 'spend_inr' and r.spend_modelled),
                         (select sum(r.cur) from jsonb_to_recordset(v_rows) as r(campaign_id text, campaign_name text, spend_modelled boolean, metric text, prev numeric, cur numeric) where r.metric = 'registered' and r.spend_modelled), 2)
  )
  select jsonb_object_agg(a.metric, jsonb_build_object(
           'previous', a.prev, 'current', a.cur, 'change', a.cur - a.prev, 'pct_change', metrics.ratio(a.cur - a.prev, a.prev)))
    into v_totals
    from (select * from sums union all select * from derived) a;

  v_total_change := (v_totals -> p_metric ->> 'change')::numeric;

  -- Drivers of the change in p_metric. For people metrics each campaign's change
  -- is split into traffic (change in landing sessions x last week's people per
  -- session) and conversion (the rest); otherwise the campaign's change.
  with m as (
    select r.campaign_id, r.campaign_name, r.prev, r.cur from jsonb_to_recordset(v_rows) as r(campaign_id text, campaign_name text, spend_modelled boolean, metric text, prev numeric, cur numeric) where r.metric = p_metric
  ), s as (
    select r.campaign_id, r.prev as s0, r.cur as s1 from jsonb_to_recordset(v_rows) as r(campaign_id text, campaign_name text, spend_modelled boolean, metric text, prev numeric, cur numeric) where r.metric = 'sessions'
  ), effects as (
    select m.campaign_id, m.campaign_name, 'traffic' as effect,
           round((s.s1 - s.s0) * coalesce(metrics.ratio(m.prev, s.s0, 10), 0), 2) as contribution,
           jsonb_build_object('sessions_previous', s.s0, 'sessions_current', s.s1,
                              'per_session_previous', metrics.ratio(m.prev, s.s0)) as detail
      from m join s using (campaign_id)
     where p_metric = any (c_people)
    union all
    select m.campaign_id, m.campaign_name, 'conversion',
           round((m.cur - m.prev) - (s.s1 - s.s0) * coalesce(metrics.ratio(m.prev, s.s0, 10), 0), 2),
           jsonb_build_object('per_session_previous', metrics.ratio(m.prev, s.s0),
                              'per_session_current', metrics.ratio(m.cur, s.s1),
                              'rate_label', 'not a per-person rate (people per anonymous session)')
      from m join s using (campaign_id)
     where p_metric = any (c_people)
    union all
    select m.campaign_id, m.campaign_name, 'campaign_change', m.cur - m.prev,
           jsonb_build_object('previous', m.prev, 'current', m.cur)
      from m
     where not (p_metric = any (c_people))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'rank', e.rank, 'campaign_id', e.campaign_id, 'campaign_name', e.campaign_name, 'effect', e.effect,
           'contribution', e.contribution,
           'share_of_total_change', metrics.ratio(e.contribution, v_total_change),
           'detail', e.detail) order by e.rank), '[]')
    into v_drivers
    from (
      select ef.*, row_number() over (order by abs(ef.contribution) desc, ef.campaign_id collate "C", ef.effect) as rank
        from effects ef where ef.contribution <> 0
    ) e
   where e.rank <= 3;

  return metrics.envelope(
    'wow', w, p_campaign_id,
    jsonb_build_object(
      'current_week', jsonb_build_object('from', v_cur_from, 'to', w.to_date),
      'previous_week', jsonb_build_object('from', v_prev_from, 'to', v_prev_to),
      'driver_metric', p_metric,
      'totals', v_totals,
      'campaigns', v_campaigns,
      'top_drivers', v_drivers),
    jsonb_build_object('metrics', to_jsonb(c_metrics), 'driver_metric_change', v_total_change),
    'Compares the 7 days ending on `to` with the 7 days before, per campaign, using the funnel''s definitions in each '
    'week (people metrics: stage reached inside the week; confirmed and attended: state at the end of the week). '
    'change = current - previous; pct_change = change / previous. Top drivers rank the contributions to the change in '
    'driver_metric by size. For people metrics each campaign''s change is split into a traffic effect (change in '
    'landing-page sessions x last week''s people per session) and a conversion effect (the rest), which sum to the '
    'campaign''s change.',
    case when p_from is not null and p_from > v_prev_from
         then jsonb_build_array('The comparison always uses the two full weeks ending on `to`; the range start is earlier than needed or ignored.')
         else '[]'::jsonb end);
end;
$$;

-- 6. Bottleneck --------------------------------------------------------------------------------

create or replace function public.metrics_bottleneck(
  p_dataset_id text, p_from date default null, p_to date default null, p_campaign_id text default null)
returns jsonb
language plpgsql
stable
set search_path = ''
set work_mem = '32MB'
set enable_nestloop = off
as $$
declare
  w metrics.win := metrics.resolve_window(p_dataset_id, p_from, p_to, p_campaign_id);
  v_medians jsonb;
  v_campaigns jsonb;
  v_worst jsonb;
  v_worst_person jsonb;
begin
  with m as (
    select * from metrics.campaign_metrics(p_dataset_id, w.from_date, w.to_date)
  ), stages as (
    select m.campaign_id, m.campaign_name, s.ord, s.stage, s.label, s.rate_kind, s.num, s.den, metrics.ratio(s.num, s.den) as rate
      from m
     cross join lateral (values
       (1, 'clicks', 'Impressions to clicks (CTR)', 'anonymous', m.clicks, m.impressions),
       (2, 'sessions', 'Clicks to landing-page sessions', 'anonymous', m.sessions, m.clicks),
       (3, 'starts', 'Sessions to registration starts', 'anonymous', m.starts, m.sessions),
       (4, 'identified', 'Registration starts to identified people', 'not_per_person', m.identified, m.starts),
       (5, 'registered', 'Identified to registered', 'per_person', m.registered, m.identified),
       (6, 'confirmed', 'Registered to confirmed', 'per_person', m.confirmed, m.registered),
       (7, 'attended', 'Confirmed to attended (show-up rate)', 'per_person', m.attended, m.confirmed)
     ) as s(ord, stage, label, rate_kind, num, den)
  ), medians as (
    select st.ord, st.stage, st.label, st.rate_kind,
           percentile_cont(0.5) within group (order by st.rate) filter (where st.rate is not null) as median,
           count(st.rate) as campaigns_with_rate
      from stages st group by st.ord, st.stage, st.label, st.rate_kind
  ), gaps as (
    select st.*, md.median, md.campaigns_with_rate,
           case when md.median > 0 and st.rate is not null then round((st.rate - md.median::numeric) / md.median::numeric, 6) end as gap_vs_median
      from stages st join medians md using (ord)
  ), ranked as (
    select g.*,
           row_number() over (partition by g.campaign_id order by g.gap_vs_median asc nulls last, g.ord) as rn,
           row_number() over (partition by g.campaign_id, (g.rate_kind = 'per_person')
                              order by g.gap_vs_median asc nulls last, g.ord) as rn_kind
      from gaps g
  )
  select
    (select jsonb_agg(jsonb_build_object('stage', md.stage, 'label', md.label, 'rate_kind', md.rate_kind,
                                         'median', round(md.median::numeric, 6), 'campaigns_with_rate', md.campaigns_with_rate)
                      order by md.ord) from medians md),
    (select coalesce(jsonb_agg(jsonb_build_object(
              'campaign_id', c.campaign_id, 'campaign_name', c.campaign_name,
              'bottleneck', (select jsonb_build_object('stage', r.stage, 'label', r.label, 'rate_kind', r.rate_kind,
                                                       'rate', r.rate, 'median', round(r.median::numeric, 6),
                                                       'gap_vs_median', r.gap_vs_median, 'numerator', r.num, 'denominator', r.den)
                               from ranked r where r.campaign_id = c.campaign_id and r.rn = 1 and r.gap_vs_median is not null),
              'per_person_bottleneck', (select jsonb_build_object('stage', r.stage, 'label', r.label, 'rate', r.rate,
                                                                  'median', round(r.median::numeric, 6), 'gap_vs_median', r.gap_vs_median,
                                                                  'numerator', r.num, 'denominator', r.den)
                                          from ranked r
                                         where r.campaign_id = c.campaign_id and r.rate_kind = 'per_person'
                                           and r.rn_kind = 1 and r.gap_vs_median is not null),
              'stages', (select jsonb_agg(jsonb_build_object('stage', g.stage, 'rate', g.rate, 'median', round(g.median::numeric, 6),
                                                             'gap_vs_median', g.gap_vs_median, 'numerator', g.num, 'denominator', g.den)
                                          order by g.ord)
                           from gaps g where g.campaign_id = c.campaign_id))
            order by c.campaign_id collate "C"), '[]')
       from (select distinct st.campaign_id, st.campaign_name from stages st
              where p_campaign_id is null or st.campaign_id = p_campaign_id) c),
    (select jsonb_build_object('campaign_id', r.campaign_id, 'campaign_name', r.campaign_name, 'stage', r.stage,
                               'label', r.label, 'rate_kind', r.rate_kind, 'rate', r.rate,
                               'median', round(r.median::numeric, 6), 'gap_vs_median', r.gap_vs_median)
       from ranked r
      where r.rn = 1 and r.gap_vs_median is not null and (p_campaign_id is null or r.campaign_id = p_campaign_id)
      order by r.gap_vs_median asc, r.campaign_id collate "C"
      limit 1),
    (select jsonb_build_object('campaign_id', r.campaign_id, 'campaign_name', r.campaign_name, 'stage', r.stage,
                               'label', r.label, 'rate', r.rate,
                               'median', round(r.median::numeric, 6), 'gap_vs_median', r.gap_vs_median)
       from ranked r
      where r.rate_kind = 'per_person' and r.rn_kind = 1 and r.gap_vs_median is not null
        and (p_campaign_id is null or r.campaign_id = p_campaign_id)
      order by r.gap_vs_median asc, r.campaign_id collate "C"
      limit 1)
    into v_medians, v_campaigns, v_worst, v_worst_person;

  return metrics.envelope(
    'bottleneck', w, p_campaign_id,
    jsonb_build_object('bottleneck', v_worst, 'per_person_bottleneck', v_worst_person, 'campaigns', v_campaigns),
    jsonb_build_object('stage_medians', v_medians),
    'For each campaign, the conversion of each funnel stage (stage / previous stage, with the funnel''s definitions over '
    'the range) is compared with the median of that stage''s conversion across the dataset''s campaigns: gap_vs_median = '
    '(rate - median) / median. A campaign''s bottleneck is its stage with the most negative gap; `bottleneck` is the '
    'largest gap among the campaigns shown. per_person_bottleneck does the same over the per-person stages only '
    '(identified to registered, registered to confirmed, confirmed to attended), since anonymous-count rates vary '
    'with the channel (e.g. paid social has a low CTR by design). Stages from anonymous counts are labelled; registration starts to identified '
    'people is not a per-person rate. Stages with no denominator (e.g. show-up before the event) are skipped.');
end;
$$;

-- 7. Threshold status --------------------------------------------------------------------------

create or replace function public.metrics_threshold_status(
  p_dataset_id text, p_from date default null, p_to date default null, p_campaign_id text default null)
returns jsonb
language plpgsql
stable
set search_path = ''
set work_mem = '32MB'
set enable_nestloop = off
as $$
declare
  w metrics.win := metrics.resolve_window(p_dataset_id, p_from, p_to, p_campaign_id);
  v_rules jsonb;
  v_campaigns jsonb;
begin
  with m as (
    select * from metrics.campaign_metrics(p_dataset_id, w.from_date, w.to_date)
  ), rules as (
    -- Per campaign and metric: the rule with the latest check_date on or before `to`, else the undated rule.
    select distinct on (t.campaign_id, t.metric) t.*
      from public.thresholds t
     where t.dataset_id = p_dataset_id
       and (p_campaign_id is null or t.campaign_id = p_campaign_id)
       and (t.check_date is null or t.check_date <= w.to_date)
     order by t.campaign_id, t.metric, t.check_date desc nulls last, t.id
  ), valued as (
    select r.*, m.campaign_name,
           case r.metric
             when 'cost_per_attendee' then m.cost_per_attendee
             when 'cost_per_registration' then m.cost_per_registration
             when 'show_up_rate' then m.show_up_rate
             when 'ctr' then m.ctr
             when 'registration_rate' then m.registration_rate
             when 'confirmation_rate' then m.confirmation_rate
             when 'attended_per_registration' then m.attended_per_registration
             when 'identified' then m.identified
             when 'registered' then m.registered
             when 'confirmed' then m.confirmed
             when 'attended' then m.attended
             when 'spend_inr' then m.spend_inr
           end as value,
           case
             when r.metric not in ('cost_per_attendee', 'cost_per_registration', 'show_up_rate', 'ctr', 'registration_rate',
                                   'confirmation_rate', 'attended_per_registration', 'identified', 'registered',
                                   'confirmed', 'attended', 'spend_inr') then 'unknown metric'
             when r.metric in ('cost_per_attendee', 'cost_per_registration') and not m.spend_modelled then 'not modelled'
             when r.metric = 'cost_per_attendee' and m.attended = 0 then 'no attendees'
             when r.metric = 'cost_per_registration' and m.registered = 0 then 'no registrations'
             when r.metric = 'show_up_rate' and m.confirmed = 0 then 'no confirmed registrations'
             when r.metric = 'ctr' and m.impressions = 0 then 'no impressions'
           end as no_value_reason
      from rules r left join m on m.campaign_id = r.campaign_id
  ), classified as (
    select v.*, metrics.classify_threshold(v.value, v.direction, v.scale_at, v.change_at, v.stop_at) as status
      from valued v
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'threshold_id', c.id, 'campaign_id', c.campaign_id, 'campaign_name', c.campaign_name, 'metric', c.metric,
           'direction', c.direction, 'value', c.value, 'scale_at', c.scale_at, 'change_at', c.change_at,
           'stop_at', c.stop_at, 'check_date', c.check_date, 'status', c.status,
           'reason', case when c.status is null then coalesce(c.no_value_reason, 'no value') end,
           'rationale', c.rationale, 'is_assumption', true)
         order by c.campaign_id collate "C", c.metric), '[]'),
         coalesce((select jsonb_agg(jsonb_build_object('campaign_id', x.campaign_id, 'campaign_name', x.campaign_name,
                                                      'status', x.status, 'metrics_evaluated', x.n)
                                    order by x.campaign_id collate "C")
                     from (select c2.campaign_id, c2.campaign_name, count(c2.status) as n,
                                  (array_agg(c2.status order by case c2.status when 'stop' then 1 when 'change' then 2
                                                                  when 'watch' then 3 when 'scale' then 4 end)
                                     filter (where c2.status is not null))[1] as status
                             from classified c2 group by c2.campaign_id, c2.campaign_name) x), '[]')
    into v_rules, v_campaigns
    from classified c;

  return metrics.envelope(
    'threshold_status', w, p_campaign_id,
    jsonb_build_object('campaigns', v_campaigns, 'rules', v_rules),
    jsonb_build_object('rules_evaluated', jsonb_array_length(v_rules)),
    'Each campaign''s metric over the range (the per-campaign definitions) is checked against its threshold: scale when '
    'it is at or better than scale_at, stop when it is at or worse than stop_at, change when it is worse than change_at, '
    'and watch otherwise (better than change_at but not yet at scale_at). "Better" follows the threshold''s direction '
    '(higher_is_better or lower_is_better). The rule used is the one with the latest check_date on or before `to`, or the '
    'undated one. A campaign''s status is its worst metric status (stop, change, watch, scale). A metric without a value '
    '(e.g. cost per attendee "not modelled") gets no status and says why.',
    '["Thresholds are team assumptions, not sourced facts."]'::jsonb);
end;
$$;

-- Access --------------------------------------------------------------------------------------

revoke all on all functions in schema metrics from public, anon, authenticated;
grant execute on all functions in schema metrics to service_role;

revoke all on function public.metrics_funnel(text, date, date, text) from public, anon, authenticated;
revoke all on function public.metrics_campaigns(text, date, date, text) from public, anon, authenticated;
revoke all on function public.metrics_targets(text, date, date, text) from public, anon, authenticated;
revoke all on function public.metrics_projection(text, date, date, text, numeric) from public, anon, authenticated;
revoke all on function public.metrics_wow(text, date, date, text, text) from public, anon, authenticated;
revoke all on function public.metrics_bottleneck(text, date, date, text) from public, anon, authenticated;
revoke all on function public.metrics_threshold_status(text, date, date, text) from public, anon, authenticated;
grant execute on function public.metrics_funnel(text, date, date, text) to service_role;
grant execute on function public.metrics_campaigns(text, date, date, text) to service_role;
grant execute on function public.metrics_targets(text, date, date, text) to service_role;
grant execute on function public.metrics_projection(text, date, date, text, numeric) to service_role;
grant execute on function public.metrics_wow(text, date, date, text, text) to service_role;
grant execute on function public.metrics_bottleneck(text, date, date, text) to service_role;
grant execute on function public.metrics_threshold_status(text, date, date, text) to service_role;

notify pgrst, 'reload schema';
