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
- LLM: Gemini via `@google/genai` with function calling (model name in an env var). Keep a provider interface so Claude can be swapped in.
- Deploy on Vercel.
- Keys live only in environment variables (`.env.local` locally, Vercel env vars in production). Never commit keys; commit a `.env.example`.

## Supabase

- Use the new key names:
  - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_...`) instead of the anon key.
  - `SUPABASE_SECRET_KEY` (`sb_secret_...`) instead of `service_role`.
- Use `DATABASE_URL` (session pooler) for migrations and imports.
- All reads and writes happen server-side with `SUPABASE_SECRET_KEY`.
- RLS stays on for every table, with no public policies.

## Gemini

- `GEMINI_API_KEY` uses Google's new `AQ.` key format. Use the latest `@google/genai` SDK and call the native Gemini API (not the OpenAI-compatible endpoint).
- The `/api/health` route (built in Stage 1) calls the models list, prints the available Gemini models, and uses the newest "Flash" model that supports function calling as `GEMINI_MODEL`.
- On a `401 ACCESS_TOKEN_TYPE_UNSUPPORTED` error, upgrade the SDK first. If it still fails, stop and tell the user to create an old-format key in Google Cloud Console.

## Hard rules

- All metrics come from SQL views or tested TypeScript functions over the database. Never hardcode a number in the UI or in the chatbot.
- The chatbot never does arithmetic in the model. It calls tools that compute, and it quotes tool results.
- No canned or keyword-matched chatbot answers.
- Separate sourced facts from assumptions everywhere (an "Assumption" tag in the UI).
- Indian number formatting (₹, lakh) in the UI.
- Write tests for every metric function with known values from `campusfest_2025`.
- Commit after each stage with a clear message. Push to `origin main` if allowed; otherwise push the working branch and open a pull request.
