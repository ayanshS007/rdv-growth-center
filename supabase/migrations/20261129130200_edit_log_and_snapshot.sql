-- Stage 2: every edit is logged and reversible, and campusfest_2025 can be
-- reset to the values as imported.
--
-- * edit_log: one row per changed field (update), or the whole row (insert,
--   delete). A trigger writes it, so no code path can skip it.
-- * Edits by the importer and by reset_dataset() are not logged row by row:
--   the importer sends the header "x-edit-source: import", and the reset sets
--   app.edit_source = 'reset' and writes one summary row instead.
-- * Who edited: header "x-edited-by" (sent by the app), else app.edited_by,
--   else the database user.
-- * original_snapshot: the rows exactly as imported, one JSON document per row.

-- Edit log -------------------------------------------------------------------------

create table public.edit_log (
  id              bigint generated always as identity primary key,
  dataset_id      text references public.datasets (dataset_id),
  table_name      text not null,
  row_id          text,
  action          text not null check (action in ('insert', 'update', 'delete', 'reset')),
  field           text,
  old_value       jsonb,
  new_value       jsonb,
  edited_at       timestamptz not null default now(),
  edited_by       text not null,
  edit_source     text not null,
  -- Set when this edit undoes an earlier one.
  reverts_edit_id bigint references public.edit_log (id)
);
comment on table public.edit_log is 'Every edit to source and management tables: one row per changed field, or the whole row for inserts and deletes. Undo an edit by writing old_value back and setting reverts_edit_id.';
create index edit_log_dataset_idx on public.edit_log (dataset_id, edited_at desc);
create index edit_log_row_idx on public.edit_log (table_name, row_id, edited_at desc);

-- Original snapshot ---------------------------------------------------------------

create table public.original_snapshot (
  dataset_id  text not null references public.datasets (dataset_id),
  table_name  text not null,
  -- The row's source id(s), joined with "|" (the dataset_id for the event row).
  row_key     text not null,
  -- The row exactly as imported, keyed by column name.
  row_data    jsonb not null,
  captured_at timestamptz not null default now(),
  primary key (dataset_id, table_name, row_key)
);
comment on table public.original_snapshot is 'Untouched copy of each imported row, written by scripts/import_xlsx.ts. reset_dataset() restores the source tables from it.';

-- Audit trigger -------------------------------------------------------------------

-- Request headers as JSON when the call came through the Supabase API, else null.
create or replace function private.request_header(p_name text)
returns text
language sql
stable
set search_path = ''
as $$
  select nullif(current_setting('request.headers', true), '')::jsonb ->> p_name;
$$;

-- Trigger arguments: the row's key columns (besides dataset_id), in order.
create or replace function private.log_row_edit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source text := coalesce(
    nullif(current_setting('app.edit_source', true), ''),
    private.request_header('x-edit-source'),
    'app');
  v_editor text := coalesce(
    private.request_header('x-edited-by'),
    nullif(current_setting('app.edited_by', true), ''),
    session_user);
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_row jsonb := coalesce(v_new, v_old);
  v_row_id text;
begin
  if v_source in ('import', 'reset') then
    return null;
  end if;

  if tg_nargs = 0 then
    v_row_id := v_row ->> 'dataset_id';
  else
    select string_agg(v_row ->> key_column, '|' order by position)
      into v_row_id
      from unnest(tg_argv) with ordinality as k (key_column, position);
  end if;

  if tg_op = 'UPDATE' then
    insert into public.edit_log (dataset_id, table_name, row_id, action, field, old_value, new_value, edited_by, edit_source)
    select v_row ->> 'dataset_id', tg_table_name, v_row_id, 'update', changed.key, v_old -> changed.key, changed.value, v_editor, v_source
      from jsonb_each(v_new) as changed
     where changed.key <> 'updated_at'
       and (v_old -> changed.key) is distinct from changed.value;
  else
    insert into public.edit_log (dataset_id, table_name, row_id, action, old_value, new_value, edited_by, edit_source)
    values (v_row ->> 'dataset_id', tg_table_name, v_row_id, lower(tg_op), v_old, v_new, v_editor, v_source);
  end if;

  return null;
end;
$$;

create trigger audit_edits after insert or update or delete on public.event
  for each row execute function private.log_row_edit();
create trigger audit_edits after insert or update or delete on public.targets
  for each row execute function private.log_row_edit('effective_at');
create trigger audit_edits after insert or update or delete on public.owners
  for each row execute function private.log_row_edit('owner_id');
create trigger audit_edits after insert or update or delete on public.campaigns
  for each row execute function private.log_row_edit('campaign_id');
create trigger audit_edits after insert or update or delete on public.daily_marketing
  for each row execute function private.log_row_edit('activity_id');
create trigger audit_edits after insert or update or delete on public.people
  for each row execute function private.log_row_edit('person_id');
create trigger audit_edits after insert or update or delete on public.interactions
  for each row execute function private.log_row_edit('interaction_id');
create trigger audit_edits after insert or update or delete on public.registrations
  for each row execute function private.log_row_edit('registration_id');
create trigger audit_edits after insert or update or delete on public.registration_history
  for each row execute function private.log_row_edit('history_id');
create trigger audit_edits after insert or update or delete on public.checkins
  for each row execute function private.log_row_edit('event_id');
create trigger audit_edits after insert or update or delete on public.tasks
  for each row execute function private.log_row_edit('id');
create trigger audit_edits after insert or update or delete on public.action_items
  for each row execute function private.log_row_edit('id');
create trigger audit_edits after insert or update or delete on public.thresholds
  for each row execute function private.log_row_edit('id');

-- Reset ------------------------------------------------------------------------------

-- Restores a dataset's source tables to original_snapshot in one transaction:
-- app edits are undone, app-added source rows are removed and deleted rows
-- come back. Tasks, action items and thresholds are kept. It refuses (and
-- changes nothing) if any of them points at a campaign or owner that is not
-- in the original import. Returns the number of rows restored per table.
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

-- Access ----------------------------------------------------------------------------

alter table public.edit_log enable row level security;
alter table public.original_snapshot enable row level security;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

revoke all on function public.reset_dataset(text, text) from public, anon, authenticated;
grant execute on function public.reset_dataset(text, text) to service_role;
revoke all on all functions in schema private from public, anon, authenticated;

-- Make the new tables visible to the Supabase API right away.
notify pgrst, 'reload schema';
