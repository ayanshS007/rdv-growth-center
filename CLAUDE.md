# RDV Growth Center

This file is the brief every session on this repo follows. Read it in full before starting work.

## Project

"RDV Growth Center" is the command center a festival growth team uses to run, monitor and optimise the attendee campaign for Rendezvous (RDV), IIT Delhi's cultural fest. It is built for the RISA Labs Growth APM assignment, Challenge A (Attendee Growth), Part 2.

The app does five things, and each one is a section of the app:

1. **Measure**: the full funnel, campaign KPIs, targets vs actuals, conversion rates, budgets and projected outcomes.
2. **Diagnose**: which campaigns over- or under-perform, where the bottlenecks are, and what drives changes week on week.
3. **Decide**: help prioritise, reallocate budget, and decide scale / change / stop against thresholds.
4. **Manage**: campaigns, tasks, owners, deadlines and action items. Every edit persists, and the analytics recompute from the edited data.
5. **AI Copilot**: an embedded chatbot that answers from live app data, diagnoses, recommends, creates tasks only after user confirmation, handles follow-ups, and says plainly when the data cannot answer.

## Datasets

Datasets are switchable in the UI. Every row is tagged with `dataset_id`.

- **`campusfest_2025`**: the RISA-provided `Attendee Dataset.xlsx` at `data/raw/` (fictional CampusFest 2025, festival 12–13 Apr 2025, records 15 Jan–20 Apr 2025).
  - Import it exactly as given.
  - Keep an untouched copy of the original import so the dataset can always be reset.
  - Reviewers will test the chatbot on this data.
  - Edits made in the app are allowed, but every edit is logged and reversible.
- **`rdv_2026_plan`**: a SIMULATED dataset for RDV 2026 (28 Sep–1 Oct 2026), built from our strategy slides.
  - Every simulated table carries `is_simulated = true`.
  - The UI shows a "Simulated" badge wherever this data appears.

## Stack

- Next.js (App Router) + TypeScript + Tailwind + shadcn/ui + Recharts.
- Supabase Postgres for persistence, with SQL migrations in `/supabase/migrations`.
- LLM: Gemini via `@google/genai` with function calling (model names in env vars: `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`). Keep a provider interface so Claude can be swapped in.
- Deploy on Vercel.
- Keys live only in environment variables (`.env.local` locally, Vercel env vars in production). Never commit keys; commit a `.env.example`.

## Supabase

- Use the new key names:
  - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_...`) instead of the anon key.
  - `SUPABASE_SECRET_KEY` (`sb_secret_...`) instead of `service_role`.
- All reads and writes happen server-side with `SUPABASE_SECRET_KEY`.
- RLS stays on for every table, with no public policies (and no grants to `anon`/`authenticated`).

## Database access (rule)

Claude Code cloud sessions cannot reach Postgres directly (the sandbox proxy carries HTTPS only). So:

- **Migrations:** `npm run db:apply` (`scripts/db/apply.ts`) runs `supabase/migrations/*.sql` in filename order through the Supabase Management API, using only `POST https://api.supabase.com/v1/projects/{SUPABASE_PROJECT_REF}/database/query` with `SUPABASE_ACCESS_TOKEN`. It records each one in `public.schema_migrations` and skips those already applied. From a laptop or CI, `npm run db:apply -- --via=postgres` does the same over `DATABASE_URL`. Never edit an applied migration; add a new file (`<YYYYMMDDHHMMSS>_<name>.sql`).
- **Data import and all app reads/writes:** the Supabase API over HTTPS with `SUPABASE_SECRET_KEY`.
- **The access token only has the Database read-write permission.** Use no other Management API endpoint. If any call returns 401/403, stop and tell the user the exact endpoint.
- **Never print token or key values** (not in logs, errors, commits or messages).

## Gemini

- `GEMINI_API_KEY` uses Google's new `AQ.` key format. Use the latest `@google/genai` SDK and call the native Gemini API (not the OpenAI-compatible endpoint).
- `/api/health` makes at most one Gemini call by default (a forced function call to `GEMINI_MODEL`). `/api/health?deep=1` with the header `x-health-token: <HEALTH_TOKEN>` also lists the available Gemini models and tests every Flash and Flash-Lite candidate with forced function calls.
  - `GEMINI_MODEL` is the newest Flash model that answers reliably: it must succeed on 3 test calls in a row. The newest model alone is not enough.
  - `GEMINI_FALLBACK_MODEL` is the next reliable model (another Flash model, or Flash-Lite if no other Flash model is reliable).
- The Copilot gets its model from `getLlmProvider()` in `src/lib/llm`. A 503 (or a timed-out attempt) is retried twice with backoff, then the request switches to `GEMINI_FALLBACK_MODEL`. The UI shows the result's `notice` ("Model busy, retried…") with `<ModelNotice>` instead of failing.
- On a `401 ACCESS_TOKEN_TYPE_UNSUPPORTED` error, upgrade the SDK first. If it still fails, stop and tell the user to create an old-format key in Google Cloud Console.

## Hard rules

- All metrics come from SQL views or tested TypeScript functions over the database. Never hardcode a number in the UI or in the chatbot.
- The chatbot never does arithmetic in the model. It calls tools that compute, and it quotes tool results.
- No canned or keyword-matched chatbot answers.
- Separate sourced facts from assumptions everywhere (an "Assumption" tag in the UI).
- Indian number formatting (₹, lakh) in the UI.
- Write tests for every metric function with known values from `campusfest_2025`.
- Commit after each stage with a clear message. Push to `origin main` if allowed; otherwise push the working branch and open a pull request.

## Code conventions (set up in Stage 1)

- **Next.js 16 with Cache Components.** Data is dynamic by default. Anything that reads request data (the dataset cookie, database queries) must render inside `<Suspense>`, or the build fails. Route handlers that must never be prerendered call `await connection()` first. Read the bundled docs in `node_modules/next/dist/docs/` before using an unfamiliar API (see `AGENTS.md`).
- **Environment.** Variable names live in `src/lib/env-schema.ts`. Server code reads values with `requireEnv("NAME", ...)` from `src/lib/env.ts`, asking only for what it uses. A missing variable shows in a banner, in the server log at startup, and in `/api/health`.
- **Data access.** `getSupabaseAdmin()` in `src/lib/supabase/server.ts` is the only data client in the app (secret key, server only). SQL for migrations and the health check goes through a `SqlRunner` (`src/lib/db/sql-runner.ts`: Management API; `src/lib/db/postgres-runner.ts`: `DATABASE_URL`).
- **Schema (Stage 2).** One table per data sheet (`event`, `targets`, `owners`, `campaigns`, `daily_marketing`, `people`, `interactions`, `registrations`, `registration_history`, `checkins`), keyed by `(dataset_id, <the dataset's own id>)`, plus `datasets`, `tasks`, `action_items`, `thresholds`, `edit_log` and `original_snapshot`. Timestamps are `timestamptz` (source values are IST). Column meanings: `docs/data_dictionary.md`. Join on IDs; the name columns on fact tables are the source's display labels.
- **Edits are logged by a trigger.** Every insert/update/delete on the source and management tables writes `edit_log` (one row per changed field). When the app edits data, create the Supabase client with the header `x-edited-by: <who>` so the log names the editor. `x-edit-source: import` (used by the importer) skips logging. Undo an edit by writing `old_value` back and setting `reverts_edit_id`. `select public.reset_dataset('campusfest_2025')` (or `supabase.rpc("reset_dataset", ...)`) restores the imported values from `original_snapshot` and keeps tasks.
- **Data scripts.** `npm run db:import` (idempotent import of the workbook, batches of 500), `npm run db:check-counts [-- --values]` (DB vs workbook, per table; `--values` compares every field), `npm run docs:data-dictionary`. Scripts must not import `server-only` modules; they read env with `readEnv(process.env, ...)` and load `.env.local` when it exists.
- **Simulated dataset (Stage 3).** `npm run db:seed-rdv [-- --dry-run]` (`scripts/seed_rdv_2026.ts`) builds `rdv_2026_plan` from `config/rdv_2026_plan.ts`, which holds every plan number with a source tag (`deck slide 1`, `deck slide 2`, `deck model` for the cost model's exact figures that slide 2 rounds, or `assumption`; a test enforces it). It uses only enum values found in `campusfest_2025`. A re-seed runs in order: `private.clear_simulated_dataset()` deletes the old fact rows (people and everything hanging off them; event, targets, owners, campaigns and thresholds stay so tasks keep valid references), `VACUUM (FULL)` gives their space back, the new rows are staged in `private.seed_staging` (at most 1,000 per INSERT), and `private.apply_simulated_seed()` loads the whole dataset in one transaction, tagged as an import. `rdv_2026_plan` is briefly empty during a re-seed. Same config, same content hash. Always-on spend is not modelled: cost per attendee is "not modelled", never 0.
- **rdv_2026_plan has no stored snapshot; its reset is the seed (script-only).** The seed is deterministic, so `original_snapshot` holds only `campusfest_2025`. To restore the seeded plan, re-run `npm run db:seed-rdv` (it takes minutes, longer than a request may run). `reset_dataset('rdv_2026_plan')` refuses and says so. The app never offers a reset button for `rdv_2026_plan`.
- **Database size budget: 250 MB at rest, 400 MB peak during a re-seed.** Because the seed deletes and vacuums the old rows before it writes the new ones, the database never holds two copies of the dataset (measured: 127 MB at rest, 138 MB peak). The seed samples `pg_database_size()` every 3 s while it runs, prints the peak per phase, and fails if either budget is exceeded. `npm run db:seed-rdv -- --sizes` reports the database and table sizes. If it is over, trim interactions first and keep every demo story.
- **Metrics layer (Stage 4).** Every number the app or the Copilot shows comes from the SQL functions `public.metrics_funnel`, `metrics_campaigns`, `metrics_targets`, `metrics_projection`, `metrics_wow`, `metrics_bottleneck` and `metrics_threshold_status` (migration `20261130100100_metrics_layer.sql`; helpers in schema `metrics`, which the API does not expose). They aggregate in the database, are plain functions (no materialized views: an edit shows up in the next call), take `(p_dataset_id, p_from, p_to, p_campaign_id)` and return one envelope `{ metric, dataset_id, is_simulated, from, to, campaign_id, values, inputs, method, notes }`. Server code calls them through `getMetrics()` (`src/lib/metrics/server.ts`); the typed wrappers and result types are in `src/lib/metrics/engine.ts` (`sqlRunnerRpc` for scripts). Dates are days in the dataset's time zone and `to` is the end of that day; null = the whole history.
  - Definitions: external = `person_type 'external'`; identified = campaign first touch (attributed to `first_campaign_id`); registered = first registration in the range (attributed to its campaign); confirmed = a registered person whose latest status at the end of the range is `confirmed`; attended = a registered person with an admitted + verified check-in by then, counted once; unique external visitors = verified admissions inside the range, walk-ins included and never attributed. Show-up rate = attended / confirmed. Cost per attendee = spend / attended. Rates from anonymous counts (impressions, clicks, sessions, starts) to people are labelled "not a per-person rate".
  - `campaign_plans` holds per-campaign plans (rdv_2026_plan only, written by its seed). `spend_modelled = false` (the always-on channels) makes cost per attendee and per registration null with reason "not modelled", never 0.
  - Thresholds (contiguous bands, migration `20261130110000_threshold_bands.sql`): scale when the metric reaches `scale_at`, stop when it is past `stop_at`, change for everything in between, in the threshold's direction. Watch only when the campaign has fewer than 30 confirmed or has not started by `to`.
  - Performance budget: every function under 1.5 s on rdv_2026_plan, in the database and on the API server. `npm run metrics:timings [-- --runs=5 --dataset=...]` measures both and fails over budget. The analytic functions set `work_mem = 32MB` and `enable_nestloop = off` (the planner cannot see the range bounds and otherwise picks nested loops).
- **Pages (Stage 5).** Measure, Diagnose and Decide read only `getMetrics()` (inside `<Suspense>`); the date range is `?from=&to=` (`src/components/date-range.tsx`; `RangeGuard` shows "the data cannot answer this range" instead of failing). Decide helpers (threshold reason, budget-move simulator, RICE) are pure and tested in `src/lib/metrics/decide.ts`. Formatting is `src/lib/format.ts` (₹, lakh). Mark assumptions with `<AssumptionTag>`. App edits go through server actions in `src/app/actions/manage.ts` with `getSupabaseAs(editor)` so `edit_log` names the editor.
- **Copilot (Stage 5).** `POST /api/copilot` runs the Gemini tool loop over `src/lib/copilot/tools.ts` (every metrics function, `list_tasks`, `propose_task`); `propose_task` writes nothing, and `POST /api/tasks` creates the task only when the user clicks Create. Answers come only from tool results and list their Sources.
- **Campaign outcomes (seed check).** `src/lib/metrics/campaign-outcomes.ts` computes attendees, attribution and cost per attendee in memory and in SQL; the seed uses it to verify the generated rows and the demo stories. Its `attendeesPerRegistrant` is the deck's "show-up" (check-ins per sign-up), not the metrics layer's `show_up_rate` (attended / confirmed).
- **Datasets.** The registry is `src/lib/datasets.ts`. Server code gets the selected dataset with `getActiveDatasetId()` from `src/lib/active-dataset.ts` (cookie `rdv_dataset`; a first visit defaults to `rdv_2026_plan` so the demo stories show). Show `<SimulatedBadge>` wherever simulated data appears.
- **LLM.** Provider-neutral types are in `src/lib/llm/types.ts`; Gemini is `src/lib/llm/gemini.ts`; retry and fallback is `src/lib/llm/fallback.ts`. Model-ranking rules are in `src/lib/llm/model-selection.ts`.
- **Tests.** `npm test` runs Vitest (`src/**/*.test.ts`). Also run `npm run typecheck` and `npm run lint` before committing. `*.live.test.ts` files test the metrics layer against the live database (campusfest_2025 known values, rdv_2026_plan demo stories); they are skipped, never faked, when the Supabase keys are not set (`src/test/live-database.ts`).

## Running in a Claude Code cloud session

- Prefix anything that makes network calls with `NODE_USE_ENV_PROXY=1` (`npm run dev`, `npm test`, `npm run db:apply`, `npm run db:import`, `npm run db:check-counts`, `npm run db:seed-rdv`, `npm run metrics:timings`). Node's `fetch` ignores the sandbox's HTTPS proxy without it.
- The sandbox proxy carries HTTPS only, so `DATABASE_URL` (raw Postgres) is refused there. Use the Management API path, which is the default.
