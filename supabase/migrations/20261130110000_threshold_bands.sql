-- Threshold rule, revised: the bands are contiguous.
--   scale  when the metric reaches scale_at (at or better, in its direction),
--   stop   when it is past stop_at (strictly worse),
--   change for everything in between (change_at is kept for reference only),
--   watch  only when the campaign has fewer than 30 confirmed people, or has
--          not started by the end of the range (too little data to decide).
-- Only these two functions change.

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
      when p_stop_at is not null and p_value < p_stop_at then 'stop'
      else 'change' end
    when p_direction = 'lower_is_better' then case
      when p_scale_at is not null and p_value <= p_scale_at then 'scale'
      when p_stop_at is not null and p_value > p_stop_at then 'stop'
      else 'change' end
  end;
$$;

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
           end as no_value_reason,
           m.confirmed,
           (c.planned_start_at at time zone w.tz)::date as planned_start
      from rules r
      left join m on m.campaign_id = r.campaign_id
      left join public.campaigns c on c.dataset_id = p_dataset_id and c.campaign_id = r.campaign_id
  ), classified as (
    select v.*,
           case
             when v.planned_start > w.to_date then 'watch'
             when coalesce(v.confirmed, 0) < 30 then 'watch'
             else metrics.classify_threshold(v.value, v.direction, v.scale_at, v.change_at, v.stop_at)
           end as status,
           case
             when v.planned_start > w.to_date then format('campaign has not started (planned start %s)', v.planned_start)
             when coalesce(v.confirmed, 0) < 30 then format('fewer than 30 confirmed (%s)', coalesce(v.confirmed, 0))
           end as watch_reason
      from valued v
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'threshold_id', c.id, 'campaign_id', c.campaign_id, 'campaign_name', c.campaign_name, 'metric', c.metric,
           'direction', c.direction, 'value', c.value, 'scale_at', c.scale_at, 'change_at', c.change_at,
           'stop_at', c.stop_at, 'check_date', c.check_date, 'status', c.status, 'confirmed', c.confirmed,
           'reason', coalesce(c.watch_reason, case when c.status is null then coalesce(c.no_value_reason, 'no value') end),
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
    'Each campaign''s metric over the range (the per-campaign definitions) is checked against its threshold. The bands '
    'are contiguous: scale when it reaches scale_at, stop when it is past stop_at, change for everything in between. '
    'Watch only when the campaign has fewer than 30 confirmed people or has not started by `to`. "Better" follows the threshold''s direction '
    '(higher_is_better or lower_is_better). The rule used is the one with the latest check_date on or before `to`, or the '
    'undated one. A campaign''s status is its worst metric status (stop, change, watch, scale). A metric without a value '
    '(e.g. cost per attendee "not modelled") gets no status and says why.',
    '["Thresholds are team assumptions, not sourced facts."]'::jsonb);
end;
$$;

revoke all on function metrics.classify_threshold(numeric, text, numeric, numeric, numeric) from public, anon, authenticated;
grant execute on function metrics.classify_threshold(numeric, text, numeric, numeric, numeric) to service_role;
revoke all on function public.metrics_threshold_status(text, date, date, text) from public, anon, authenticated;
grant execute on function public.metrics_threshold_status(text, date, date, text) to service_role;

notify pgrst, 'reload schema';
