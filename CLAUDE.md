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
- Use `DATABASE_URL` (session pooler) for migrations and imports.
- All reads and writes happen server-side with `SUPABASE_SECRET_KEY`.
- RLS stays on for every table, with no public policies.

## Gemini

- `GEMINI_API_KEY` uses Google's new `AQ.` key format. Use the latest `@google/genai` SDK and call the native Gemini API (not the OpenAI-compatible endpoint).
- The `/api/health` route (built in Stage 1) calls the models list, prints the available Gemini models, and tests every Flash and Flash-Lite candidate with forced function calls.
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
- **Data access.** `getSupabaseAdmin()` in `src/lib/supabase/server.ts` is the only data client (secret key, server only). `withPostgres()` in `src/lib/db/postgres.ts` (`DATABASE_URL`) is for migrations, imports and health checks.
- **Datasets.** The registry is `src/lib/datasets.ts`. Server code gets the selected dataset with `getActiveDatasetId()` from `src/lib/active-dataset.ts` (cookie `rdv_dataset`). Show `<SimulatedBadge>` wherever simulated data appears.
- **LLM.** Provider-neutral types are in `src/lib/llm/types.ts`; Gemini is `src/lib/llm/gemini.ts`; retry and fallback is `src/lib/llm/fallback.ts`. Model-ranking rules are in `src/lib/llm/model-selection.ts`.
- **Tests.** `npm test` runs Vitest (`src/**/*.test.ts`). Also run `npm run typecheck` and `npm run lint` before committing.

## Running in a Claude Code cloud session

- Start the dev server with `NODE_USE_ENV_PROXY=1 npm run dev`. Node's `fetch` ignores the sandbox's HTTPS proxy without it, so Supabase and Gemini calls fail.
- The sandbox proxy carries HTTPS only, so a raw Postgres connection through `DATABASE_URL` is refused there. Migrations and imports over `DATABASE_URL` must run somewhere else (the user's machine, CI, or Vercel). Code that needs `DATABASE_URL` cannot be verified end to end from a cloud session.
