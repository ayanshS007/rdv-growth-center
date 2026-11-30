-- Stage 4 (part 3): indexes for the metrics layer's hot paths. Timed on
-- rdv_2026_plan (scripts/time_metrics.ts): metrics_campaigns 406 -> 292 ms,
-- metrics_funnel 751 -> 647 ms in the database.
--
-- * Latest registration status per registration (distinct on registration_id
--   order by effective_at desc, history_id desc): read in index order, with
--   person_id and status in the index, so no sort and no heap visit.
-- * First registration per person (distinct on person_id order by
--   registered_at, registration_id), with the campaign in the index.
-- * Verified admissions per person (a partial index: the only check-ins that
--   count as attendance).
--
-- The first two make older indexes redundant (they are prefixes of the new
-- ones), so those are dropped to keep the database inside its size budget.

create index registration_history_latest_idx
  on public.registration_history (dataset_id, registration_id, effective_at desc, history_id desc)
  include (person_id, status);
drop index public.registration_history_registration_idx;

create index registrations_first_idx
  on public.registrations (dataset_id, person_id, registered_at, registration_id)
  include (campaign_id);
drop index public.registrations_person_idx;

create index checkins_admitted_idx
  on public.checkins (dataset_id, person_id)
  include (occurred_at)
  where result = 'admitted' and verification = 'verified';

analyze public.registration_history;
analyze public.registrations;
analyze public.checkins;
