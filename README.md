# RDV Growth Center

A command center for the growth team running the attendee campaign for **Rendezvous (RDV)**, IIT Delhi's cultural fest. Built for the RISA Labs Growth APM assignment, Challenge A (Attendee Growth), Part 2.

It runs on two switchable datasets: the RISA-provided **CampusFest 2025** workbook exactly as given, and a **simulated RDV 2026 plan** built from our strategy deck. The "Simulated" badge appears wherever the simulated data shows. Every number on every page, and every number the Copilot quotes, comes from SQL functions over the live database. Nothing is hardcoded.

## What it does (the five sections)

| Section | Page | What you can do |
|---|---|---|
| **Control Center** | `/` (home) | Everything at a glance. North star (verified attendees vs target), four KPI tiles with week-on-week deltas and sparklines, the funnel with the bottleneck stage in red, the cumulative trend vs target, a bet board (status badge, deciding metric gauge, cost per attendee, Create task), open tasks and insights. A first visit opens the simulated `rdv_2026_plan` so the demo stories show. |
| **1. Measure** | `/measure` | KPI cards vs target: unique external visitors (attendees), registrations, spend vs budget (with pacing), cost per attendee, and the projection to event day. Also a funnel chart with stage-to-stage conversion, the daily cumulative trend against the target version in force each day, a full campaign table and a date range. |
| **2. Diagnose** | `/diagnose` | A bottleneck card: the funnel stage furthest below the dataset's median, shown for any stage and for per-person stages, with its evidence (n of N people). Week-on-week drivers of registrations (traffic vs conversion effects). A leaderboard vs each campaign's own plan. |
| **3. Decide** | `/decide` | One row per campaign with a **scale / change / stop / watch** badge, the deciding metric, its value, the scale and stop marks, a one-line reason and the campaign's other rules. A **budget-move simulator**: move ₹X from campaign A to B and see projected attendees at each campaign's cost per attendee, with the assumption shown. A **RICE** priority list. |
| **4. Manage** | `/manage`, `/data` | A tasks table and a Kanban (owner, due date, priority, status, campaign) with create and edit, saved to the database. A data grid to edit `daily_marketing` spend: each edit persists, is logged in `edit_log`, the metrics recompute on the next read, and **Undo** writes the old value back (linked by `reverts_edit_id`). The CampusFest 2025 reset button restores the imported data. |
| **5. AI Copilot** | panel on every page | Gemini function calling with conversation history. It answers only from tool results that wrap the metrics layer, shows **Sources**, says plainly when the data cannot answer, and proposes tasks as cards. A task is created only when you click **Create**. |

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["Pages: Measure, Diagnose, Decide, Manage, Data"]
    CP["Copilot panel"]
  end
  subgraph Server["Next.js 16 on Vercel"]
    RSC["Server components: getMetrics"]
    SA["Server actions: tasks, spend edits, reset"]
    API["POST /api/copilot: tool loop"]
    TASKS["POST /api/tasks: create on click"]
    LLM["lib/llm: Gemini provider, retry and fallback"]
  end
  subgraph DB["Supabase Postgres, RLS on, secret key only"]
    MF["public.metrics_* SQL functions"]
    T[("Source tables per sheet, tasks, thresholds, campaign_plans")]
    LOG[("edit_log by trigger, original_snapshot for reset")]
  end
  G["Gemini API, function calling"]
  UI --> RSC --> MF --> T
  UI --> SA --> T --> LOG
  CP --> API --> LLM --> G
  API -->|tools| MF
  CP --> TASKS --> T
```

- **Metrics layer.** Seven plain SQL functions (`supabase/migrations/20261130100100_metrics_layer.sql`) aggregate in Postgres. They use no materialized views, so an edit shows up in the next call. Each returns `{ metric, dataset_id, is_simulated, from, to, campaign_id, values, inputs, method, notes }`, so any number can be explained. The typed wrappers are in `src/lib/metrics/engine.ts`, and server code calls them through `getMetrics()`.
- **Edits.** A trigger writes every insert, update and delete to `edit_log` (one row per changed field, with the old and new value), naming the editor from the `x-edited-by` header. `reset_dataset('campusfest_2025')` restores the imported values from `original_snapshot`.
- **LLM.** `src/lib/llm` holds a provider-neutral interface, so Claude can be swapped in. Gemini is called with `@google/genai`. On a 503 or a timeout it retries twice with backoff, then switches to `GEMINI_FALLBACK_MODEL`, and the UI shows the notice.

## Data

- **`campusfest_2025`** is the RISA `Attendee Dataset.xlsx` (in `data/raw/`), imported exactly as given: one table per sheet, keyed by the dataset's own ids, with identical import copies stored once. `npm run db:check-counts -- --values` compares every field with the workbook. An untouched copy lives in `original_snapshot`, so the dataset can always be reset. Column meanings are in `docs/data_dictionary.md`.
- **`rdv_2026_plan`** is a **simulated** plan for RDV 2026 (28 Sep–1 Oct 2026). `npm run db:seed-rdv` generates it deterministically from `config/rdv_2026_plan.ts`.
  - Every number in that config carries a source tag: deck slide, deck model, or assumption. A test enforces the tags.
  - The plan has five bets (B1–B5) and three always-on channels. The always-on spend is existing spend that is not modelled: its cost per attendee is "not modelled", never 0.
  - It uses only enum values found in campusfest_2025, and every row has `is_simulated = true`.
  - It carries built-in demo stories, which the seed and the tests check: B3 has low show-up, B5 is the cost outlier, B1 beats its target.
  - It keeps no stored snapshot. Re-running the seed restores it, script-only. The database is 128 MB at rest, with a 140 MB peak during a re-seed.

## Metric definitions

| Term | Definition |
|---|---|
| External | `people.person_type = 'external'`. Only external people count. |
| Identified | An external person whose first touch is a campaign. Counted on `first_seen_at`, attributed to `first_campaign_id`. |
| Registered | An external person whose **first** registration falls in the range, attributed to that registration's campaign. |
| Confirmed | A registered person whose latest registration status at the end of the range is `confirmed`. |
| Attended | A registered person with an `admitted` + `verified` check-in by the end of the range, counted once. |
| Unique external visitors | External people with an admitted + verified check-in inside the range. Walk-ins are included and never attributed to a campaign. |
| Show-up rate | attended / confirmed |
| Cost per attendee | spend / attended. Null with reason "not modelled" when a campaign's spend is not modelled. |
| Anonymous counts | Impressions, clicks, sessions and starts. Any rate from them to people is labelled "not a per-person rate". |
| Targets | The `targets` row in force on each date (latest `effective_at`). Budget pacing compares spend with a linear plan to date, which is an **assumption**. |
| Projection | To the event's last day, as of `to`, using only data up to then: a run-rate and a least-squares trend on the last 14 days. After the event it returns actuals. |
| Week on week | The 7 days ending on `to` vs the 7 before. Drivers split each campaign's change into a traffic effect and a conversion effect. |
| Bottleneck | The stage with the largest gap below the dataset's median conversion for that stage. |
| Thresholds | Contiguous bands. **Scale** when the metric reaches `scale_at`, **stop** when it is past `stop_at`, **change** in between, in the threshold's direction. **Watch** only with fewer than 30 confirmed, or before the campaign starts. Thresholds are team assumptions. |

Dates are days in the dataset's time zone (IST), and `to` means the end of that day.

## Copilot design

- **Tools** (`src/lib/copilot/tools.ts`): `get_funnel`, `get_campaigns`, `get_targets`, `get_projection`, `get_week_on_week`, `get_bottleneck`, `get_threshold_status` (all wrap `lib/metrics`), plus `list_tasks` and `propose_task`. The dataset is the one selected in the UI; the model cannot choose it.
- **Rules.** It answers only from tool results and quotes them, and the model does no arithmetic (formatting such as 0.586 → 58.6% is allowed). It says plainly when the data cannot answer, for example "weather is not tracked in the dataset". It labels assumptions and simulated data.
- **Loop.** `POST /api/copilot` runs up to 6 tool rounds with the conversation history. It returns the answer, the **Sources** (each tool, metric, dataset and range used), any task proposals, and the model notice.
- **Tasks.** `propose_task` writes nothing. The panel shows a card, and `POST /api/tasks` creates the task only when the user clicks **Create** (`created_by = copilot`, logged as "copilot (confirmed by user)"). Campaign or owner ids that don't exist in the dataset are dropped.

## Test results

`npm test` gives **132 tests, all passing**. Live-database tests are skipped, never faked, when the keys are absent.

| Known value (campusfest_2025, computed independently from the xlsx) | Expected | App |
|---|---|---|
| Revised target from 15 Mar 2025 | 3,600 / 3,200 / 2,200 / ₹3,00,000 | same |
| Launch plan before 15 Mar | 3,200 / 2,800 / 1,800 / ₹2,40,000 | same |
| Funnel: identified / registered / confirmed / attended | 3,500 / 2,800 / 2,500 / 1,925 | same |
| Walk-ins / unique external visitors / total spend | 125 / 2,050 / ₹2,74,000 | same |
| C02 Paid Social: spend / confirmed / attended / show-up / cost per attendee | 93,000 / 580 / 340 / 58.6% / ₹274 | same (₹273.53) |
| C04 College Partnerships: attended / show-up / cost per attendee | 385 / 91.7% / ₹81 | same (₹80.52) |
| Unique visitors on day 1 / day 2 | 1,430 / 1,345 | same |
| rdv: B3 show-up / B5 cost vs median of the other bets / B1 vs plan | ~55% / ≥ 3x / above target | 66.2% as attended ÷ confirmed (55.0% as attended ÷ registered, the deck's definition) / 4.36x / +20.0% |

The other tests cover:
- conversion and drop-off arithmetic
- campaigns summing to the funnel
- projections checked against an independent least-squares fit
- week-on-week drivers summing to the change
- bottleneck medians
- threshold bands at their boundaries, in both directions
- an uncommitted edit changing the next call
- the budget-move simulator, RICE scoring and the seed pipeline

Every metric function runs under 1 s on `rdv_2026_plan`, the larger dataset (`npm run metrics:timings`; budget 1.5 s).

## Setup

1. Create a Supabase project and a Gemini API key.
2. Copy `.env.example` to `.env.local` and fill it in. Never commit keys.
3. Run the commands below in order. In a Claude Code cloud session, prefix each one with `NODE_USE_ENV_PROXY=1`.

```bash
npm ci
```

```bash
npm run db:apply
```

```bash
npm run db:import
```

```bash
npm run db:seed-rdv
```

```bash
npm run dev
```

Checks: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run metrics:timings`, and `/api/health` (add `?deep=1` with the `x-health-token` header for the model checks).

### Environment variables (set these names in Vercel)

| Name | Required | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | yes | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | yes | Publishable key (`sb_publishable_…`) |
| `SUPABASE_SECRET_KEY` | yes | Secret key (`sb_secret_…`), server only; all reads and writes |
| `SUPABASE_ACCESS_TOKEN` | yes | Management API token (Database read-write only): migrations and health check |
| `SUPABASE_PROJECT_REF` | yes | The project ref |
| `GEMINI_API_KEY` | yes | Gemini API key |
| `GEMINI_MODEL` | yes | Copilot model: the newest Flash model that passes 3 calls in a row |
| `GEMINI_FALLBACK_MODEL` | yes | Model used when `GEMINI_MODEL` is busy after two retries |
| `HEALTH_TOKEN` | optional | Unlocks `/api/health?deep=1` |
| `DATABASE_URL` | optional | Only for `db:apply -- --via=postgres` from a laptop or CI; not needed on Vercel |

## Tools and plans used

- **App:** Next.js 16 (App Router, Cache Components), TypeScript, Tailwind CSS, shadcn/ui, Recharts.
- **Data:** Supabase Postgres with SQL migrations, RLS on and no public policies. Migrations run over the Management API.
- **LLM:** Google Gemini through `@google/genai` with function calling. The model names come from environment variables, chosen with `/api/health?deep=1`.
- **Hosting:** Vercel.
- **Build:** written with Claude Code (Anthropic), stage by stage, with tests at every stage.

## Known limitations

- **No sign-in.** Anyone with the URL can use the app, and edits are logged as "app user". There are no per-person accounts.
- **Decide.**
  - The budget simulator is linear: average cost per attendee, no saturation or ramp-up.
  - RICE impact, confidence and effort are rule-based assumptions; effort is fixed at 1 person-week.
  - The Decide page always uses the whole history; there is no date range there.
- **Thresholds.** The CampusFest 2025 thresholds are team defaults that I added as logged app edits, tagged as assumptions. The workbook has none.
- **B3 show-up.** On the brief's definition (attended ÷ confirmed) it is 66.2%. The ~55% story holds on the deck's definition (attended ÷ registered). Recalibrating the seed would bring it to ~55% on both.
- **Manage.**
  - The Kanban has no drag and drop: change status from the card.
  - The data grid edits only `daily_marketing` spend.
  - The Undo button covers field edits of spend, tasks and thresholds; deleted rows are restored only by a reset.
- **Copilot.**
  - History is text only: earlier tool results are not replayed.
  - Answers are not streamed.
  - It has no automated tests; I checked it by hand on follow-ups, questions the data cannot answer, and confirm-to-create.
- **Projection.** Visitors are projected only when a show-up assumption is passed in; walk-ins are not projected.
- **Week on week.** It uses fixed 7-day weeks ending on `to`.
- **UI tests.** There are no UI or end-to-end tests: the tests cover the metric functions, the helpers and the seed.
