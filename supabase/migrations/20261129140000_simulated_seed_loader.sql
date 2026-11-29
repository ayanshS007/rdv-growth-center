-- Stage 3: load a simulated dataset (rdv_2026_plan) in one transaction.
--
-- scripts/seed_rdv_2026.ts generates the rows, uploads them to
-- private.seed_staging in chunks of at most 1,000 rows, then calls
-- private.apply_simulated_seed(), which in ONE transaction:
--   1. deletes the dataset's source rows, its thresholds and its snapshot,
--   2. inserts the staged rows, one statement per chunk (at most 1,000 rows),
--   3. writes the same rows to original_snapshot, so
--      reset_dataset('<dataset>') restores the seeded values,
--   4. removes the run's staging rows.
--
-- * Writes are tagged app.edit_source = 'import', so the edit-log trigger
--   skips them, exactly as for the campusfest_2025 import.
-- * It only rewrites datasets with is_simulated = true, and every staged row
--   must carry that dataset_id and is_simulated = true: it can never change
--   campusfest_2025.
-- * Tasks and action items are kept (the campaigns and owners they point at
--   must still exist after the rewrite). Thresholds are seeded from the
--   plan config, so the dataset's thresholds are replaced.

-- Staging -----------------------------------------------------------------------------

create table private.seed_staging (
  run_id     text not null,
  dataset_id text not null references public.datasets (dataset_id),
  table_name text not null,
  chunk_no   integer not null check (chunk_no >= 0),
  rows       jsonb not null check (jsonb_typeof(rows) = 'array' and jsonb_array_length(rows) between 1 and 1000),
  staged_at  timestamptz not null default now(),
  primary key (run_id, table_name, chunk_no)
);
comment on table private.seed_staging is 'Rows of a simulated dataset waiting to be loaded by private.apply_simulated_seed(): one JSON array of at most 1,000 rows per chunk. Emptied by the load.';

alter table private.seed_staging enable row level security;
revoke all on table private.seed_staging from public, anon, authenticated;

-- Load ----------------------------------------------------------------------------------

create or replace function private.apply_simulated_seed(p_dataset_id text, p_run_id text, p_edited_by text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  -- Source tables in load order, and each one's key column (besides dataset_id).
  v_tables constant text[] := array[
    'event', 'targets', 'owners', 'campaigns', 'people', 'daily_marketing',
    'interactions', 'registrations', 'registration_history', 'checkins'];
  v_key_columns constant jsonb := '{
    "event": null, "targets": "effective_at", "owners": "owner_id", "campaigns": "campaign_id",
    "people": "person_id", "daily_marketing": "activity_id", "interactions": "interaction_id",
    "registrations": "registration_id", "registration_history": "history_id", "checkins": "event_id"}';
  v_table text;
  v_key_sql text;
  v_chunk record;
  v_rows bigint;
  v_table_rows bigint;
  v_snapshot_rows bigint := 0;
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

  delete from public.thresholds where dataset_id = p_dataset_id;
  foreach v_table in array v_tables loop
    execute format('delete from public.%I where dataset_id = $1', v_table) using p_dataset_id;
  end loop;
  delete from public.original_snapshot where dataset_id = p_dataset_id;

  foreach v_table in array v_tables loop
    v_table_rows := 0;
    v_key_sql := case
      when v_key_columns ->> v_table is null then quote_literal(p_dataset_id)
      else format('r ->> %L', v_key_columns ->> v_table)
    end;
    for v_chunk in
      select s.rows from private.seed_staging s
       where s.run_id = p_run_id and s.table_name = v_table
       order by s.chunk_no
    loop
      execute format('insert into public.%1$I select * from jsonb_populate_recordset(null::public.%1$I, $1)', v_table)
        using v_chunk.rows;
      get diagnostics v_rows = row_count;
      v_table_rows := v_table_rows + v_rows;

      execute format(
        'insert into public.original_snapshot (dataset_id, table_name, row_key, row_data) '
        'select $1, $2, %s, r from jsonb_array_elements($3) r', v_key_sql)
        using p_dataset_id, v_table, v_chunk.rows;
      get diagnostics v_rows = row_count;
      v_snapshot_rows := v_snapshot_rows + v_rows;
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

  return v_counts || jsonb_build_object('thresholds', v_threshold_rows, 'original_snapshot', v_snapshot_rows);
end;
$$;

comment on function private.apply_simulated_seed(text, text, text) is 'Rewrites a simulated dataset from private.seed_staging in one transaction, with edit_source = import (not logged as edits), and refreshes its original_snapshot. Refuses non-simulated datasets.';

revoke all on function private.apply_simulated_seed(text, text, text) from public, anon, authenticated;
