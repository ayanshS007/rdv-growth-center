/**
 * Times every metrics function (public.metrics_*) on a dataset (default
 * rdv_2026_plan, the large one) and fails if any takes 1.5 s or more in the
 * database.
 *
 * - Database time: EXPLAIN (ANALYZE) of the call through the SqlRunner
 *   (Management API, or DATABASE_URL with --via=postgres): planning +
 *   execution inside Postgres, without network.
 * - API time: the same call through PostgREST RPC with the secret key, as
 *   the app makes it. "server" is Supabase's x-envoy-upstream-service-time
 *   header (PostgREST + database, no network); "round trip" is measured here
 *   and includes the network from where this runs.
 * Each call runs --runs times (default 3); the table shows the median and the
 * slowest run. It fails if any database or server time reaches 1.5 s.
 *
 * Usage:
 *   npm run metrics:timings
 *   npm run metrics:timings -- --dataset=campusfest_2025 --runs=5
 *
 * In a Claude Code cloud session, prefix with NODE_USE_ENV_PROXY=1.
 */
import { type MetricFunction, metricsCallSql } from "@/lib/metrics/engine";

import { readEnv } from "@/lib/env-schema";

import { createRunnerFromEnv, exitWithError, parseViaFlag } from "./lib/runner";

const BUDGET_MS = 1_500;

interface Call {
  fn: MetricFunction;
  label: string;
  args: Record<string, string | number | null>;
}

/** One call per function: the whole history, and "as of" dates before the event where that is the slow path. */
function callsFor(datasetId: string, beforeEvent: string): Call[] {
  const ds = { p_dataset_id: datasetId };
  return [
    { fn: "metrics_funnel", label: "funnel (whole history)", args: ds },
    { fn: "metrics_campaigns", label: "per campaign (whole history)", args: ds },
    { fn: "metrics_targets", label: "targets vs actuals + pacing (daily series)", args: ds },
    { fn: "metrics_projection", label: `projection as of ${beforeEvent}`, args: { ...ds, p_to: beforeEvent } },
    { fn: "metrics_wow", label: `week on week to ${beforeEvent}`, args: { ...ds, p_to: beforeEvent } },
    { fn: "metrics_bottleneck", label: "bottleneck (whole history)", args: ds },
    { fn: "metrics_threshold_status", label: "threshold status (whole history)", args: ds },
  ];
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

async function main() {
  const argv = process.argv.slice(2);
  const flag = (name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
  const datasetId = flag("dataset") ?? "rdv_2026_plan";
  const runs = Math.max(1, Number(flag("runs") ?? 3));
  const runner = await createRunnerFromEnv(parseViaFlag(argv));
  const env = readEnv(process.env, "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY");
  const rpcUrl = (fn: string) => `${env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/$/, "")}/rest/v1/rpc/${fn}`;
  /** One PostgREST call; returns [round trip ms, server ms from x-envoy-upstream-service-time]. */
  const callApi = async (call: Call): Promise<[number, number]> => {
    const t0 = performance.now();
    const res = await fetch(rpcUrl(call.fn), {
      method: "POST",
      headers: { apikey: env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${env.SUPABASE_SECRET_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(call.args),
    });
    const body = await res.text();
    const roundTrip = performance.now() - t0;
    if (!res.ok) throw new Error(`POST ${rpcUrl(call.fn)} -> HTTP ${res.status}: ${body.slice(0, 300)}`);
    return [roundTrip, Number(res.headers.get("x-envoy-upstream-service-time") ?? Number.NaN)];
  };

  try {
    const [event] = await runner.query<{ before_event: string }>(
      `select ((event_starts_at at time zone timezone)::date - 13)::text as before_event from public.event where dataset_id = '${datasetId.replaceAll("'", "''")}'`,
    );
    if (!event) throw new Error(`Unknown dataset ${datasetId}`);
    const calls = callsFor(datasetId, event.before_event);
    console.log(`Timing the metrics layer on ${datasetId}, ${runs} run(s) each (database time via ${runner.via}; API time via PostgREST)\n`);

    const results: { call: Call; db: number[]; server: number[]; api: number[] }[] = [];
    for (const call of calls) {
      const db: number[] = [];
      const server: number[] = [];
      const api: number[] = [];
      for (let i = 0; i < runs; i++) {
        const [row] = await runner.query<{ "QUERY PLAN": unknown }>(
          `-- metrics:timing\nexplain (analyze, format json) ${metricsCallSql(call.fn, call.args)}`,
        );
        const plan = (typeof row["QUERY PLAN"] === "string" ? JSON.parse(row["QUERY PLAN"]) : row["QUERY PLAN"]) as {
          "Planning Time": number;
          "Execution Time": number;
        }[];
        db.push(plan[0]["Planning Time"] + plan[0]["Execution Time"]);

        const [roundTrip, serverMs] = await callApi(call);
        api.push(roundTrip);
        server.push(serverMs);
      }
      results.push({ call, db, server, api });
    }

    const ms = (x: number) => (Number.isFinite(x) ? `${Math.round(x).toLocaleString("en-IN")} ms` : "n/a");
    const max = (xs: number[]) => Math.max(...xs);
    const cols = (r: (typeof results)[number]) => [
      ms(median(r.db)), ms(max(r.db)), ms(median(r.server)), ms(max(r.server)), ms(median(r.api)), ms(max(r.api)),
    ];
    const heads = ["DB median", "DB max", "server med", "server max", "trip med", "trip max"];
    const header = `${"function".padEnd(26)} ${"call".padEnd(44)} ${heads.map((h) => h.padStart(10)).join(" ")}`;
    console.log(header);
    console.log("-".repeat(header.length));
    for (const r of results) console.log(`${r.call.fn.padEnd(26)} ${r.call.label.padEnd(44)} ${cols(r).map((c) => c.padStart(10)).join(" ")}`);
    console.log("\nDB = EXPLAIN ANALYZE in Postgres; server = PostgREST + Postgres (x-envoy-upstream-service-time); trip = round trip from here.");
    console.log("\nMarkdown:\n");
    console.log("| Function | Call | DB median | DB max | API server median | API server max | Round trip median | Round trip max |");
    console.log("|---|---|---:|---:|---:|---:|---:|---:|");
    for (const r of results) console.log(`| \`${r.call.fn}\` | ${r.call.label} | ${cols(r).join(" | ")} |`);

    const slow = results.filter((r) => max(r.db) >= BUDGET_MS || max(r.server) >= BUDGET_MS);
    if (slow.length) {
      console.error(`\n${slow.length} function(s) took ${BUDGET_MS} ms or more: ${slow.map((r) => r.call.fn).join(", ")}`);
      process.exit(1);
    }
    console.log(`\nEvery function ran under ${BUDGET_MS.toLocaleString("en-IN")} ms in the database and on the API server.`);
  } finally {
    await runner.close();
  }
}

main().catch(exitWithError);
