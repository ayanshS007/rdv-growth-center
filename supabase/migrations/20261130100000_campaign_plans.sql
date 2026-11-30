-- Stage 4 (part 1): per-campaign plans, so the metrics can tell "spend not
-- modelled" from "spend 0" and compare a campaign with its own plan.
--
-- * campusfest_2025 has no per-campaign plans (the workbook only has dataset
--   targets), so it has no rows here: every campaign's spend counts as modelled.
-- * rdv_2026_plan gets one row per campaign from config/rdv_2026_plan.ts,
--   written by its seed. The always-on channels have spend_modelled = false:
--   their spend is existing RDV spend recorded as 0, and their cost per
--   attendee is "not modelled", never 0.
-- * Plans are plans, not outcomes; `basis` says where each figure comes from
--   (deck slide or assumption).

create table public.campaign_plans (
  dataset_id          text not null references public.datasets (dataset_id),
  is_simulated        boolean not null default false,
  campaign_id         text not null,
  kind                text check (kind in ('bet', 'always_on')),
  planned_attendees   integer check (planned_attendees >= 0),
  planned_sign_ups    integer check (planned_sign_ups >= 0),
  planned_impressions bigint check (planned_impressions >= 0),
  -- Null when spend_modelled is false: the spend is not modelled, not zero.
  planned_spend_inr   bigint check (planned_spend_inr >= 0),
  spend_modelled      boolean not null default true,
  basis               text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  primary key (dataset_id, campaign_id),
  foreign key (dataset_id, campaign_id) references public.campaigns (dataset_id, campaign_id) deferrable initially deferred,
  check (spend_modelled or planned_spend_inr is null)
);
comment on table public.campaign_plans is 'Per-campaign plans (planned attendees, sign-ups, impressions, spend), where a plan provides them. spend_modelled = false means the campaign''s recorded spend (0) is not modelled: cost per attendee is "not modelled", never 0. Datasets without rows (campusfest_2025) have no per-campaign plans and all spend counts as modelled.';
comment on column public.campaign_plans.basis is 'Where the figures come from (deck slide, deck model or assumption).';

create trigger set_updated_at before update on public.campaign_plans
  for each row execute function private.set_updated_at();
create trigger audit_edits after insert or update or delete on public.campaign_plans
  for each row execute function private.log_row_edit('campaign_id');

alter table public.campaign_plans enable row level security;
revoke all on public.campaign_plans from anon, authenticated;
grant select, insert, update, delete on public.campaign_plans to service_role;

-- The seed's load step now also writes campaign_plans (staged like thresholds).
create or replace function private.apply_simulated_seed(p_dataset_id text, p_run_id text, p_edited_by text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  -- Source tables in load order.
  v_tables constant text[] := array[
    'event', 'targets', 'owners', 'campaigns', 'people', 'daily_marketing',
    'interactions', 'registrations', 'registration_history', 'checkins'];
  v_key_columns constant jsonb := '{"campaigns": "campaign_id", "owners": "owner_id"}';
  v_table text;
  v_chunk record;
  v_rows bigint;
  v_table_rows bigint;
  v_threshold_rows bigint := 0;
  v_plan_rows bigint := 0;
  v_counts jsonb := '{}';
  v_bad bigint;
begin
  if not exists (select 1 from public.datasets d where d.dataset_id = p_dataset_id and d.is_simulated) then
    raise exception 'apply_simulated_seed only rewrites simulated datasets, and "%" is not one', p_dataset_id;
  end if;
  if not exists (select 1 from private.seed_staging s where s.run_id = p_run_id and s.dataset_id = p_dataset_id) then
    raise exception 'Nothing is staged for run "%" of dataset "%"', p_run_id, p_dataset_id;
  end if;

  select count(*) into v_bad
    from private.seed_staging s
   where s.run_id = p_run_id
     and (s.dataset_id <> p_dataset_id or s.table_name <> all (v_tables || array['thresholds', 'campaign_plans']));
  if v_bad > 0 then
    raise exception 'Run "%" has % chunk(s) for another dataset or an unknown table', p_run_id, v_bad;
  end if;

  select count(*) into v_bad
    from private.seed_staging s
   cross join lateral jsonb_array_elements(s.rows) r
   where s.run_id = p_run_id
     and ((r ->> 'dataset_id') is distinct from p_dataset_id or (r -> 'is_simulated') is distinct from 'true'::jsonb);
  if v_bad > 0 then
    raise exception '% staged row(s) are not simulated rows of "%"', v_bad, p_dataset_id;
  end if;

  -- Tasks and action items survive the rewrite, so what they point at must too.
  select count(*) into v_bad
    from (
      select 'campaigns' as source_table, campaign_id as source_id from public.tasks where dataset_id = p_dataset_id
      union all select 'owners', owner_id from public.tasks where dataset_id = p_dataset_id
      union all select 'campaigns', campaign_id from public.action_items where dataset_id = p_dataset_id
      union all select 'owners', owner_id from public.action_items where dataset_id = p_dataset_id
    ) refs
   where refs.source_id is not null
     and not exists (
       select 1
         from private.seed_staging s
        cross join lateral jsonb_array_elements(s.rows) r
        where s.run_id = p_run_id
          and s.table_name = refs.source_table
          and r ->> (v_key_columns ->> refs.source_table) = refs.source_id);
  if v_bad > 0 then
    raise exception 'Seed blocked: % task or action item reference(s) point at campaigns or owners that are not in the new plan. Reassign or delete them first.', v_bad;
  end if;

  perform set_config('app.edit_source', 'import', true);
  perform set_config('app.edited_by', coalesce(nullif(p_edited_by, ''), session_user), true);
  set constraints all deferred;

  -- The clear step already emptied the large tables; this removes the small
  -- ones, and anything written to the dataset since the clear.
  delete from public.thresholds where dataset_id = p_dataset_id;
  delete from public.campaign_plans where dataset_id = p_dataset_id;
  foreach v_table in array v_tables loop
    execute format('delete from public.%I where dataset_id = $1', v_table) using p_dataset_id;
  end loop;

  foreach v_table in array v_tables loop
    v_table_rows := 0;
    for v_chunk in
      select s.rows from private.seed_staging s
       where s.run_id = p_run_id and s.table_name = v_table
       order by s.chunk_no
    loop
      execute format('insert into public.%1$I select * from jsonb_populate_recordset(null::public.%1$I, $1)', v_table)
        using v_chunk.rows;
      get diagnostics v_rows = row_count;
      v_table_rows := v_table_rows + v_rows;
    end loop;
    v_counts := v_counts || jsonb_build_object(v_table, v_table_rows);
  end loop;

  for v_chunk in
    select s.rows from private.seed_staging s
     where s.run_id = p_run_id and s.table_name = 'thresholds'
     order by s.chunk_no
  loop
    insert into public.thresholds (dataset_id, is_simulated, campaign_id, metric, direction, scale_at, change_at, stop_at, check_date, rationale)
    select t.dataset_id, t.is_simulated, t.campaign_id, t.metric, t.direction, t.scale_at, t.change_at, t.stop_at, t.check_date, t.rationale
      from jsonb_populate_recordset(null::public.thresholds, v_chunk.rows) t;
    get diagnostics v_rows = row_count;
    v_threshold_rows := v_threshold_rows + v_rows;
  end loop;

  for v_chunk in
    select s.rows from private.seed_staging s
     where s.run_id = p_run_id and s.table_name = 'campaign_plans'
     order by s.chunk_no
  loop
    insert into public.campaign_plans (dataset_id, is_simulated, campaign_id, kind, planned_attendees, planned_sign_ups,
                                       planned_impressions, planned_spend_inr, spend_modelled, basis)
    select p.dataset_id, p.is_simulated, p.campaign_id, p.kind, p.planned_attendees, p.planned_sign_ups,
           p.planned_impressions, p.planned_spend_inr, p.spend_modelled, p.basis
      from jsonb_populate_recordset(null::public.campaign_plans, v_chunk.rows) p;
    get diagnostics v_rows = row_count;
    v_plan_rows := v_plan_rows + v_rows;
  end loop;

  -- This run's staging, and anything a failed run left behind a day ago.
  delete from private.seed_staging where run_id = p_run_id or staged_at < now() - interval '1 day';

  return v_counts || jsonb_build_object('thresholds', v_threshold_rows, 'campaign_plans', v_plan_rows);
end;
$$;

comment on function private.apply_simulated_seed(text, text, text) is 'Seed step 4: rewrites a simulated dataset (source tables, thresholds, campaign_plans) from private.seed_staging in one transaction, with edit_source = import (not logged as edits). Keeps no snapshot: the seed is deterministic, so re-running it restores the dataset. Refuses non-simulated datasets.';
revoke all on function private.apply_simulated_seed(text, text, text) from public, anon, authenticated;

notify pgrst, 'reload schema';
