-- Stage 2: the dataset registry and one table per data sheet of the RISA
-- "Attendee Dataset.xlsx" (see docs/data_dictionary.md).
--
-- * Every table keeps the dataset's own IDs and is keyed by
--   (dataset_id, <source id>), so another dataset can reuse ids like "C01".
-- * Every table carries dataset_id and is_simulated.
-- * Source timestamps are IST (+05:30); they are stored as timestamptz.
-- * Foreign keys are DEFERRABLE INITIALLY DEFERRED so a reset can delete and
--   reinsert a dataset inside one transaction.
-- * RLS is on with no policies, and anon/authenticated have no grants: only
--   the secret key (service_role) can read or write.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- Dataset registry ----------------------------------------------------------

create table public.datasets (
  dataset_id   text primary key,
  label        text not null,
  description  text,
  is_simulated boolean not null default false,
  created_at   timestamptz not null default now()
);
comment on table public.datasets is 'Datasets the UI can switch between. Every other table has a dataset_id.';

insert into public.datasets (dataset_id, label, description, is_simulated) values
  ('campusfest_2025', 'CampusFest 2025', 'RISA-provided attendee dataset: fictional festival on 12–13 Apr 2025, records 15 Jan–20 Apr 2025.', false),
  ('rdv_2026_plan', 'RDV 2026 plan', 'Simulated plan for Rendezvous 2026 (28 Sep–1 Oct 2026), built from strategy slides.', true)
on conflict (dataset_id) do nothing;

-- Event (sheet "Event", event.csv): one row per dataset ---------------------

create table public.event (
  dataset_id      text primary key references public.datasets (dataset_id),
  is_simulated    boolean not null default false,
  event_name      text not null,
  history_start   date not null,
  history_end     date not null,
  event_starts_at timestamptz not null,
  event_ends_at   timestamptz not null,
  timezone        text not null,
  currency        text not null,
  fictional       boolean not null
);
comment on table public.event is 'Sheet "Event": the planned event and the covered history window.';

-- Targets (sheet "Targets", targets.csv): versioned by effective_at ---------

create table public.targets (
  dataset_id                      text not null references public.datasets (dataset_id),
  is_simulated                    boolean not null default false,
  effective_at                    timestamptz not null,
  identified_external_people_goal integer,
  registration_goal               integer,
  unique_external_visitors_goal   integer,
  marketing_budget_inr            bigint,
  target_version                  text,
  primary key (dataset_id, effective_at)
);
comment on table public.targets is 'Sheet "Targets": each row is a full version of the targets, in force from effective_at until the next version.';

-- Owners (team): derived from owner_id/owner_name on every sheet ------------

create table public.owners (
  dataset_id   text not null references public.datasets (dataset_id),
  is_simulated boolean not null default false,
  owner_id     text not null,
  owner_name   text not null,
  primary key (dataset_id, owner_id)
);
comment on table public.owners is 'Campaign owners (the team). The workbook has no team sheet, so rows are the distinct owner_id/owner_name pairs found on its sheets.';

-- Campaigns (sheet "Campaigns", campaigns.csv) -------------------------------

create table public.campaigns (
  dataset_id       text not null references public.datasets (dataset_id),
  is_simulated     boolean not null default false,
  campaign_id      text not null,
  owner_id         text not null,
  campaign_name    text not null,
  channel          text not null,
  target_audience  text,
  objective        text,
  owner_name       text,
  created_at       timestamptz,
  planned_start_at timestamptz,
  planned_end_at   timestamptz,
  primary key (dataset_id, campaign_id),
  foreign key (dataset_id, owner_id) references public.owners (dataset_id, owner_id) deferrable initially deferred
);
comment on table public.campaigns is 'Sheet "Campaigns": campaign plans (planned dates are plans, not outcomes).';
create index campaigns_owner_idx on public.campaigns (dataset_id, owner_id);

-- Daily marketing (sheet "Daily Marketing", campaign_daily.csv) -------------

create table public.daily_marketing (
  dataset_id            text not null references public.datasets (dataset_id),
  is_simulated          boolean not null default false,
  activity_id           text not null,
  campaign_id           text not null,
  owner_id              text not null,
  campaign_name         text,
  owner_name            text,
  activity_date         date not null,
  impressions           integer,
  clicks                integer,
  reported_reach        integer,
  landing_page_sessions integer,
  registration_starts   integer,
  marketing_spend_inr   bigint,
  platform              text,
  primary key (dataset_id, activity_id),
  foreign key (dataset_id, campaign_id) references public.campaigns (dataset_id, campaign_id) deferrable initially deferred,
  foreign key (dataset_id, owner_id) references public.owners (dataset_id, owner_id) deferrable initially deferred
);
comment on table public.daily_marketing is 'Sheet "Daily Marketing": anonymous daily campaign counts and net spend (whole INR; negative = vendor credit). Exact repeated activity_ids in the source are import copies and are stored once.';
create index daily_marketing_campaign_idx on public.daily_marketing (dataset_id, campaign_id, activity_date);
create index daily_marketing_date_idx on public.daily_marketing (dataset_id, activity_date);

-- People (sheet "People", people.csv) ----------------------------------------

create table public.people (
  dataset_id          text not null references public.datasets (dataset_id),
  is_simulated        boolean not null default false,
  person_id           text not null,
  first_campaign_id   text,
  owner_id            text not null,
  person_name         text not null,
  person_type         text not null check (person_type in ('external', 'internal', 'staff', 'test')),
  first_seen_at       timestamptz not null,
  first_touch_source  text not null check (first_touch_source in ('campaign', 'internal_registration', 'walk_in', 'event_access')),
  first_campaign_name text,
  owner_name          text,
  primary key (dataset_id, person_id),
  foreign key (dataset_id, first_campaign_id) references public.campaigns (dataset_id, campaign_id) deferrable initially deferred,
  foreign key (dataset_id, owner_id) references public.owners (dataset_id, owner_id) deferrable initially deferred
);
comment on table public.people is 'Sheet "People": identified people. person_id is the identity key; names can repeat.';
create index people_first_campaign_idx on public.people (dataset_id, first_campaign_id);
create index people_first_seen_idx on public.people (dataset_id, first_seen_at);
create index people_type_idx on public.people (dataset_id, person_type);

-- Interactions (sheet "Interest and Engagement", lead_interactions.csv) -----

create table public.interactions (
  dataset_id     text not null references public.datasets (dataset_id),
  is_simulated   boolean not null default false,
  interaction_id text not null,
  person_id      text not null,
  campaign_id    text not null,
  owner_id       text not null,
  person_name    text,
  campaign_name  text,
  owner_name     text,
  occurred_at    timestamptz not null,
  event_type     text not null check (event_type in (
    'page_visit', 'brochure_download', 'registration_start', 'event_question_submitted',
    'nurture_email_sent', 'nurture_email_opened', 'nurture_email_clicked', 'opted_out')),
  detail         text,
  primary key (dataset_id, interaction_id),
  foreign key (dataset_id, person_id) references public.people (dataset_id, person_id) deferrable initially deferred,
  foreign key (dataset_id, campaign_id) references public.campaigns (dataset_id, campaign_id) deferrable initially deferred,
  foreign key (dataset_id, owner_id) references public.owners (dataset_id, owner_id) deferrable initially deferred
);
comment on table public.interactions is 'Sheet "Interest and Engagement": dated, identified engagement actions. campaign_id is the action context.';
create index interactions_person_idx on public.interactions (dataset_id, person_id, occurred_at);
create index interactions_campaign_idx on public.interactions (dataset_id, campaign_id, occurred_at);
create index interactions_date_idx on public.interactions (dataset_id, occurred_at);
create index interactions_type_idx on public.interactions (dataset_id, event_type);

-- Registrations (sheet "Registrations", registrations.csv) ------------------

create table public.registrations (
  dataset_id      text not null references public.datasets (dataset_id),
  is_simulated    boolean not null default false,
  registration_id text not null,
  person_id       text not null,
  campaign_id     text not null,
  owner_id        text not null,
  person_name     text,
  campaign_name   text,
  owner_name      text,
  registered_at   timestamptz not null,
  primary key (dataset_id, registration_id),
  foreign key (dataset_id, person_id) references public.people (dataset_id, person_id) deferrable initially deferred,
  foreign key (dataset_id, campaign_id) references public.campaigns (dataset_id, campaign_id) deferrable initially deferred,
  foreign key (dataset_id, owner_id) references public.owners (dataset_id, owner_id) deferrable initially deferred
);
comment on table public.registrations is 'Sheet "Registrations": one row per registration. campaign_id is the recorded acquisition source.';
create index registrations_person_idx on public.registrations (dataset_id, person_id);
create index registrations_campaign_idx on public.registrations (dataset_id, campaign_id, registered_at);
create index registrations_date_idx on public.registrations (dataset_id, registered_at);

-- Registration history (sheet "Registration History", registration_history.csv)

create table public.registration_history (
  dataset_id      text not null references public.datasets (dataset_id),
  is_simulated    boolean not null default false,
  history_id      text not null,
  registration_id text not null,
  person_id       text not null,
  campaign_id     text not null,
  owner_id        text not null,
  person_name     text,
  campaign_name   text,
  owner_name      text,
  effective_at    timestamptz not null,
  status          text not null check (status in ('interested', 'confirmed', 'cancelled', 'waitlisted')),
  primary key (dataset_id, history_id),
  foreign key (dataset_id, registration_id) references public.registrations (dataset_id, registration_id) deferrable initially deferred,
  foreign key (dataset_id, person_id) references public.people (dataset_id, person_id) deferrable initially deferred,
  foreign key (dataset_id, campaign_id) references public.campaigns (dataset_id, campaign_id) deferrable initially deferred,
  foreign key (dataset_id, owner_id) references public.owners (dataset_id, owner_id) deferrable initially deferred
);
comment on table public.registration_history is 'Sheet "Registration History": full registration-state versions. For any date, use the latest version per registration_id at or before it. Exact repeated history_ids in the source are import copies and are stored once.';
create index registration_history_registration_idx on public.registration_history (dataset_id, registration_id, effective_at desc);
create index registration_history_person_idx on public.registration_history (dataset_id, person_id);
create index registration_history_campaign_idx on public.registration_history (dataset_id, campaign_id, effective_at);
create index registration_history_date_idx on public.registration_history (dataset_id, effective_at);

-- Check-ins (sheet "Check-ins", checkins.csv) --------------------------------

create table public.checkins (
  dataset_id      text not null references public.datasets (dataset_id),
  is_simulated    boolean not null default false,
  event_id        text not null,
  person_id       text not null,
  registration_id text,
  campaign_id     text,
  owner_id        text not null,
  person_name     text,
  campaign_name   text,
  owner_name      text,
  occurred_at     timestamptz not null,
  result          text not null check (result in ('admitted', 'denied', 'pending')),
  verification    text not null check (verification in ('verified', 'unverified')),
  source          text not null check (source in ('scanner', 'manual')),
  primary key (dataset_id, event_id),
  foreign key (dataset_id, person_id) references public.people (dataset_id, person_id) deferrable initially deferred,
  foreign key (dataset_id, registration_id) references public.registrations (dataset_id, registration_id) deferrable initially deferred,
  foreign key (dataset_id, campaign_id) references public.campaigns (dataset_id, campaign_id) deferrable initially deferred,
  foreign key (dataset_id, owner_id) references public.owners (dataset_id, owner_id) deferrable initially deferred
);
comment on table public.checkins is 'Sheet "Check-ins": admission observations. Only admitted + verified establishes attendance. Empty campaign_id means unattributed. Exact repeated event_ids in the source are import copies and are stored once.';
create index checkins_person_idx on public.checkins (dataset_id, person_id, occurred_at);
create index checkins_campaign_idx on public.checkins (dataset_id, campaign_id, occurred_at);
create index checkins_date_idx on public.checkins (dataset_id, occurred_at);
create index checkins_registration_idx on public.checkins (dataset_id, registration_id);

-- Access: RLS on, no policies; only service_role (the secret key) ----------

alter table public.datasets enable row level security;
alter table public.event enable row level security;
alter table public.targets enable row level security;
alter table public.owners enable row level security;
alter table public.campaigns enable row level security;
alter table public.daily_marketing enable row level security;
alter table public.people enable row level security;
alter table public.interactions enable row level security;
alter table public.registrations enable row level security;
alter table public.registration_history enable row level security;
alter table public.checkins enable row level security;

revoke all on all tables in schema public from anon, authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
