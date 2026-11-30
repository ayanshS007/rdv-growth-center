-- Storage: a simulated dataset (rdv_2026_plan) keeps no stored snapshot.
--
-- rdv_2026_plan is deterministic: the same config gives the same rows (and
-- the same content hash), so "reset rdv_2026_plan" means re-running its seed
-- (npm run db:seed-rdv, script-only). Its original_snapshot rows were a full
-- second copy of the dataset (about 130 MB of a 250 MB budget), and the old
-- one-transaction rewrite held the old rows, the new rows, both snapshots and
-- the staging copy at once.
--
-- The seed now runs in four steps (scripts/seed_rdv_2026.ts):
--   1. private.clear_simulated_dataset() deletes the dataset's large fact
--      tables (people, daily marketing, interactions, registrations, history,
--      check-ins) in one transaction. The small tables (event, targets,
--      owners, campaigns, thresholds) stay, so tasks and action items keep
--      valid campaign and owner references across the commit.
--   2. VACUUM (FULL) gives the deleted rows' space back before anything new
--      is written. rdv_2026_plan is briefly empty here.
--   3. The new rows are staged in private.seed_staging (as before).
--   4. private.apply_simulated_seed() rewrites the whole dataset from staging
--      in one transaction (no snapshot), then the staging table is vacuumed.
--
-- campusfest_2025 keeps its snapshot: reset_dataset('campusfest_2025') still
-- restores the imported values.

-- 1. Drop the stored copies of simulated datasets -----------------------------------------

delete from public.original_snapshot s
 using public.datasets d
 where d.dataset_id = s.dataset_id and d.is_simulated;

comment on table public.original_snapshot is 'Untouched copy of each imported row of campusfest_2025, written by scripts/import_xlsx.ts. reset_dataset() restores the source tables from it. Simulated datasets have no rows here: their seed rebuilds them.';

-- 2. reset_dataset: simulated datasets are rebuilt by their seed -----------------------------

create or replace function public.reset_dataset(p_dataset_id text, p_edited_by text default 'app')
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_tables constant text[] := array[
    'event', 'targets', 'owners', 'campaigns', 'people', 'daily_marketing',
    'interactions', 'registrations', 'registration_history', 'checkins'];
  v_table text;
  v_restored bigint;
  v_counts jsonb := '{}';
  v_blocking bigint;
begin
  if exists (select 1 from public.datasets d where d.dataset_id = p_dataset_id and d.is_simulated) then
    raise exception 'Dataset "%" is simulated and keeps no stored snapshot: re-run its seed (npm run db:seed-rdv) to restore it.', p_dataset_id;
  end if;
  if not exists (select 1 from public.original_snapshot where dataset_id = p_dataset_id) then
    raise exception 'No original snapshot for dataset "%". Run the import first.', p_dataset_id;
  end if;

  select count(*) into v_blocking
    from (
      select 'campaigns' as source_table, campaign_id as source_id from public.tasks where dataset_id = p_dataset_id
      union all select 'owners', owner_id from public.tasks where dataset_id = p_dataset_id
      union all select 'campaigns', campaign_id from public.action_items where dataset_id = p_dataset_id
      union all select 'owners', owner_id from public.action_items where dataset_id = p_dataset_id
      union all select 'campaigns', campaign_id from public.thresholds where dataset_id = p_dataset_id
    ) refs
   where refs.source_id is not null
     and not exists (
       select 1 from public.original_snapshot s
        where s.dataset_id = p_dataset_id and s.table_name = refs.source_table and s.row_key = refs.source_id);
  if v_blocking > 0 then
    raise exception 'Reset blocked: % task, action item or threshold reference(s) point at campaigns or owners added after the import. Reassign or delete them first.', v_blocking;
  end if;

  perform set_config('app.edit_source', 'reset', true);
  set constraints all deferred;

  foreach v_table in array v_tables loop
    execute format('delete from public.%I where dataset_id = $1', v_table) using p_dataset_id;
  end loop;

  foreach v_table in array v_tables loop
    execute format(
      'insert into public.%1$I select (jsonb_populate_record(null::public.%1$I, s.row_data)).* '
      'from public.original_snapshot s where s.dataset_id = $1 and s.table_name = %2$L',
      v_table, v_table)
      using p_dataset_id;
    get diagnostics v_restored = row_count;
    v_counts := v_counts || jsonb_build_object(v_table, v_restored);
  end loop;

  insert into public.edit_log (dataset_id, table_name, action, new_value, edited_by, edit_source)
  values (p_dataset_id, '*', 'reset', v_counts, coalesce(nullif(p_edited_by, ''), session_user), 'reset');

  return v_counts;
end;
$$;

revoke all on function public.reset_dataset(text, text) from public, anon, authenticated;
grant execute on function public.reset_dataset(text, text) to service_role;

-- 3. Clear step: delete the large tables before the new rows are written -----------------------

-- Deletes a simulated dataset's fact rows (people and everything that hangs
-- off them) in one transaction, tagged as an import so the edit log skips it.
-- event, targets, owners, campaigns and thresholds stay until the load, so a
-- task or action item never points at a deleted campaign or owner between
-- the two steps. p_campaign_ids / p_owner_ids are the new plan's ids: it
-- refuses (and deletes nothing) when a task or action item points at one
-- that the new plan drops, exactly like the load would.
create or replace function private.clear_simulated_dataset(
  p_dataset_id text, p_campaign_ids text[], p_owner_ids text[], p_edited_by text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  -- Children before parents (the foreign keys are deferred anyway).
  v_tables constant text[] := array[
    'checkins', 'registration_history', 'registrations', 'interactions', 'daily_marketing', 'people'];
  v_table text;
  v_rows bigint;
  v_counts jsonb := '{}';
  v_bad bigint;
begin
  if not exists (select 1 from public.datasets d where d.dataset_id = p_dataset_id and d.is_simulated) then
    raise exception 'clear_simulated_dataset only clears simulated datasets, and "%" is not one', p_dataset_id;
  end if;
  if coalesce(cardinality(p_campaign_ids), 0) = 0 or coalesce(cardinality(p_owner_ids), 0) = 0 then
    raise exception 'The new plan''s campaign and owner ids are required';
  end if;

  select count(*) into v_bad
    from (
      select 'campaigns' as source_table, campaign_id as source_id from public.tasks where dataset_id = p_dataset_id
      union all select 'owners', owner_id from public.tasks where dataset_id = p_dataset_id
      union all select 'campaigns', campaign_id from public.action_items where dataset_id = p_dataset_id
      union all select 'owners', owner_id from public.action_items where dataset_id = p_dataset_id
    ) refs
   where refs.source_id is not null
     and not (case refs.source_table
                when 'campaigns' then refs.source_id = any (p_campaign_ids)
                else refs.source_id = any (p_owner_ids) end);
  if v_bad > 0 then
    raise exception 'Seed blocked: % task or action item reference(s) point at campaigns or owners that are not in the new plan. Reassign or delete them first.', v_bad;
  end if;

  perform set_config('app.edit_source', 'import', true);
  perform set_config('app.edited_by', coalesce(nullif(p_edited_by, ''), session_user), true);
  set constraints all deferred;

  foreach v_table in array v_tables loop
    execute format('delete from public.%I where dataset_id = $1', v_table) using p_dataset_id;
    get diagnostics v_rows = row_count;
    v_counts := v_counts || jsonb_build_object(v_table, v_rows);
  end loop;

  delete from public.original_snapshot where dataset_id = p_dataset_id;
  get diagnostics v_rows = row_count;
  v_counts := v_counts || jsonb_build_object('original_snapshot', v_rows);

  -- Staging a failed run left behind.
  delete from private.seed_staging where dataset_id = p_dataset_id;
  get diagnostics v_rows = row_count;
  v_counts := v_counts || jsonb_build_object('seed_staging', v_rows);

  return v_counts;
end;
$$;

comment on function private.clear_simulated_dataset(text, text[], text[], text) is 'Seed step 1: deletes a simulated dataset''s fact tables (not event, targets, owners, campaigns, thresholds), tagged as an import. Refuses non-simulated datasets, and plans that drop a campaign or owner a task points at.';

-- 4. Load step: the whole dataset from staging, in one transaction, no snapshot -----------------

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
     and (s.dataset_id <> p_dataset_id or s.table_name <> all (v_tables || array['thresholds']));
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

  -- This run's staging, and anything a failed run left behind a day ago.
  delete from private.seed_staging where run_id = p_run_id or staged_at < now() - interval '1 day';

  return v_counts || jsonb_build_object('thresholds', v_threshold_rows);
end;
$$;

comment on function private.apply_simulated_seed(text, text, text) is 'Seed step 4: rewrites a simulated dataset from private.seed_staging in one transaction, with edit_source = import (not logged as edits). Keeps no snapshot: the seed is deterministic, so re-running it restores the dataset. Refuses non-simulated datasets.';

revoke all on function private.clear_simulated_dataset(text, text[], text[], text) from public, anon, authenticated;
revoke all on function private.apply_simulated_seed(text, text, text) from public, anon, authenticated;
