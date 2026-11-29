import "server-only";

import { SqlRunnerError, createManagementApiRunner } from "@/lib/db/sql-runner";
import { requireEnv } from "@/lib/env";
import { findEnvFormatWarnings, findMissingEnvVars } from "@/lib/env-schema";
import { GeminiProvider, listGeminiModels } from "@/lib/llm/gemini";
import {
  type FlashCandidate,
  type GeminiModelSummary,
  pickModels,
  rankFlashCandidates,
} from "@/lib/llm/model-selection";
import { LlmError } from "@/lib/llm/types";
import { getSupabaseAdmin } from "@/lib/supabase/server";

export type CheckStatus = "OK" | "FAIL";

export interface CheckResult {
  status: CheckStatus;
  durationMs: number;
  detail?: Record<string, unknown>;
  error?: string;
  hint?: string;
}

export interface HealthReport {
  status: CheckStatus;
  /** "basic" makes at most one Gemini call; "deep" runs the full model probe. */
  mode: "basic" | "deep";
  checkedAt: string;
  env: { status: CheckStatus; missing: string[]; warnings: string[] };
  checks: { database: CheckResult; supabase: CheckResult; gemini: CheckResult };
}

/** A model counts as reliable only if this many test calls in a row succeed. */
export const RELIABILITY_CALLS = 3;
const TEST_CALL_TIMEOUT_MS = 20_000;

class CheckFailure extends Error {
  constructor(
    message: string,
    readonly extra: { code?: string; hint?: string; detail?: Record<string, unknown> } = {},
  ) {
    super(message);
  }
}

function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = (err as { code?: unknown }).code;
  const prefix = typeof code === "string" && code ? `${code}: ` : "";
  // Node reports a failed connect to several addresses (IPv4 and IPv6) as an
  // AggregateError whose own message is empty: list the inner errors instead.
  if (err instanceof AggregateError && err.errors.length > 0) {
    return prefix + err.errors.map((inner) => (inner as Error).message ?? String(inner)).join("; ");
  }
  return `${prefix}${err.message || err.name}`;
}

async function timed(
  run: () => Promise<{ detail?: Record<string, unknown> }>,
): Promise<CheckResult> {
  const started = performance.now();
  const durationMs = () => Math.round(performance.now() - started);
  try {
    const { detail } = await run();
    return { status: "OK", durationMs: durationMs(), detail };
  } catch (err) {
    const extra = err instanceof CheckFailure ? err.extra : {};
    return {
      status: "FAIL",
      durationMs: durationMs(),
      error: extra.code ? `${extra.code}: ${(err as Error).message}` : describeError(err),
      hint: extra.hint ?? (err instanceof LlmError ? err.hint : undefined),
      detail: extra.detail,
    };
  }
}

/**
 * (a) `select 1` through the Supabase Management API
 * (POST https://api.supabase.com/v1/projects/{ref}/database/query), which
 * needs only HTTPS. A 401/403 names the exact endpoint.
 */
function checkDatabase(): Promise<CheckResult> {
  return timed(async () => {
    const env = requireEnv("SUPABASE_ACCESS_TOKEN", "SUPABASE_PROJECT_REF");
    const runner = createManagementApiRunner({
      accessToken: env.SUPABASE_ACCESS_TOKEN,
      projectRef: env.SUPABASE_PROJECT_REF,
      timeoutMs: 20_000,
      retries: 1,
    });
    let rows;
    try {
      rows = await runner.query<{ ok: number }>("select 1 as ok");
    } catch (err) {
      throw new CheckFailure(describeError(err), {
        hint:
          err instanceof SqlRunnerError && err.authFailure
            ? "The Management API rejected SUPABASE_ACCESS_TOKEN. It needs the Database read-write permission for this project."
            : undefined,
      });
    }
    if (rows[0]?.ok !== 1) throw new Error(`select 1 returned ${JSON.stringify(rows)}`);
    return { detail: { query: "select 1", result: rows[0].ok, via: runner.target } };
  });
}

/**
 * (b) The Supabase API answers with SUPABASE_SECRET_KEY. The auth admin API
 * accepts only an elevated key, so success proves the key is a working
 * secret key. The REST probe reads the datasets table through PostgREST, the
 * app's data path.
 */
function checkSupabase(): Promise<CheckResult> {
  return timed(async () => {
    const supabase = getSupabaseAdmin();

    const { error: authError } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1 });
    if (authError) {
      throw new CheckFailure(`auth admin API: ${authError.message}`, {
        code: authError.code ?? (authError.status ? `HTTP ${authError.status}` : undefined),
      });
    }

    const { count, error: restError, status: restStatus } = await supabase
      .from("datasets")
      .select("*", { count: "exact", head: true });
    if (restError) {
      throw new CheckFailure(`REST API: ${restError.message}`, {
        code: restError.code || `HTTP ${restStatus}`,
        hint:
          restError.code === "PGRST205"
            ? "The datasets table is missing: apply the migrations (npm run db:apply)."
            : undefined,
      });
    }

    return {
      detail: {
        authAdminApi: "OK: secret key accepted",
        restApi: `OK: PostgREST reachable, key accepted (${count} datasets registered)`,
      },
    };
  });
}

interface TestCall {
  ok: boolean;
  latencyMs: number;
  error?: string;
  hint?: string;
}

interface Reliability {
  model: string;
  tier: FlashCandidate["tier"] | "configured";
  reliable: boolean;
  passes: string;
  calls: TestCall[];
}

/** One tiny forced function call. Raw: no retry or fallback, so it measures the model itself. */
async function testCall(apiKey: string, model: string): Promise<TestCall> {
  const started = performance.now();
  const latencyMs = () => Math.round(performance.now() - started);
  const timeout = AbortSignal.timeout(TEST_CALL_TIMEOUT_MS);
  try {
    const result = await new GeminiProvider({ apiKey, model }).generate({
      messages: [{ role: "user", text: 'Health check. Call report_status with status "ok".' }],
      tools: [
        {
          name: "report_status",
          description: "Report the result of a health check.",
          parameters: {
            type: "object",
            properties: { status: { type: "string", enum: ["ok"] } },
            required: ["status"],
          },
        },
      ],
      toolChoice: "required",
      signal: timeout,
    });
    const call = result.toolCalls[0];
    if (call?.name === "report_status" && call.args.status === "ok") {
      return { ok: true, latencyMs: latencyMs() };
    }
    return {
      ok: false,
      latencyMs: latencyMs(),
      error: call ? `wrong function call: ${call.name}(${JSON.stringify(call.args)})` : "no function call returned",
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: latencyMs(),
      error: timeout.aborted ? `timed out after ${TEST_CALL_TIMEOUT_MS / 1000} s` : describeError(err),
      hint: err instanceof LlmError ? err.hint : undefined,
    };
  }
}

/** Up to RELIABILITY_CALLS calls in a row; stops at the first failure. */
async function testReliability(
  apiKey: string,
  model: string,
  tier: Reliability["tier"],
): Promise<Reliability> {
  const calls: TestCall[] = [];
  while (calls.length < RELIABILITY_CALLS) {
    const call = await testCall(apiKey, model);
    calls.push(call);
    if (!call.ok) break;
  }
  const passed = calls.filter((c) => c.ok).length;
  return {
    model,
    tier,
    reliable: passed === RELIABILITY_CALLS,
    passes: `${passed}/${RELIABILITY_CALLS}`,
    calls,
  };
}

/**
 * (c, default) Exactly one Gemini call: a forced function call to
 * GEMINI_MODEL, with no retry or fallback, so it reports the model itself.
 */
function checkGeminiBasic(): Promise<CheckResult> {
  return timed(async () => {
    const env = requireEnv("GEMINI_API_KEY", "GEMINI_MODEL");
    const call = await testCall(env.GEMINI_API_KEY, env.GEMINI_MODEL);
    const detail = { model: env.GEMINI_MODEL, geminiCalls: 1, testCall: call };
    if (!call.ok) {
      throw new CheckFailure(`GEMINI_MODEL=${env.GEMINI_MODEL} failed its test call: ${call.error}`, {
        detail,
        hint:
          call.hint ??
          "If Google says the model is busy (503) or the call timed out, it is usually temporary. " +
            "/api/health?deep=1 (with the x-health-token header) tests every Flash model and recommends GEMINI_MODEL and GEMINI_FALLBACK_MODEL.",
      });
    }
    return { detail };
  });
}

/**
 * (c, deep) Lists the models the key can see, then tests every Flash and
 * Flash-Lite candidate in parallel with RELIABILITY_CALLS forced function
 * calls in a row. Recommends the newest reliable Flash model for GEMINI_MODEL
 * and the next reliable one for GEMINI_FALLBACK_MODEL, and checks the
 * configured values against them. Runs only for /api/health?deep=1 with a
 * valid x-health-token header.
 */
function checkGeminiDeep(): Promise<CheckResult> {
  return timed(async () => {
    const { GEMINI_API_KEY: apiKey } = requireEnv("GEMINI_API_KEY");
    const models = await listGeminiModels(apiKey);
    console.log(formatModelTable(models));

    const ranked = {
      flash: rankFlashCandidates(models, "flash"),
      flashLite: rankFlashCandidates(models, "flash-lite"),
    };
    const configured = {
      GEMINI_MODEL: process.env.GEMINI_MODEL?.trim() || null,
      GEMINI_FALLBACK_MODEL: process.env.GEMINI_FALLBACK_MODEL?.trim() || null,
    };

    const toTest = new Map<string, Reliability["tier"]>();
    for (const c of [...ranked.flash, ...ranked.flashLite]) toTest.set(c.id, c.tier);
    for (const id of Object.values(configured)) if (id && !toTest.has(id)) toTest.set(id, "configured");

    const reliability = await Promise.all(
      [...toTest].map(([model, tier]) => testReliability(apiKey, model, tier)),
    );
    const byModel = new Map(reliability.map((r) => [r.model, r]));
    for (const r of reliability) {
      console.log(
        `[health] ${r.model.padEnd(28)} ${r.passes} ${r.reliable ? "reliable" : `not reliable (${r.calls.at(-1)?.error})`}`,
      );
    }

    const recommended = pickModels(ranked, (id) => byModel.get(id)?.reliable === true);

    const describeConfigured = (id: string | null) =>
      id
        ? {
            value: id,
            inModelsList: models.some((m) => m.id === id),
            reliable: byModel.get(id)?.reliable ?? false,
            passes: byModel.get(id)?.passes,
            lastError: byModel.get(id)?.reliable ? undefined : byModel.get(id)?.calls.at(-1)?.error,
          }
        : { value: null, note: "not set" };

    const detail = {
      modelCount: models.length,
      models,
      candidates: { flash: ranked.flash.map((c) => c.id), flashLite: ranked.flashLite.map((c) => c.id) },
      reliabilityRule: `${RELIABILITY_CALLS} forced function calls in a row, ${TEST_CALL_TIMEOUT_MS / 1000} s timeout each, no retries`,
      reliability,
      recommended: {
        GEMINI_MODEL: recommended.primary,
        GEMINI_FALLBACK_MODEL: recommended.fallback,
      },
      configured: {
        GEMINI_MODEL: describeConfigured(configured.GEMINI_MODEL),
        GEMINI_FALLBACK_MODEL: describeConfigured(configured.GEMINI_FALLBACK_MODEL),
      },
    };

    const problems: string[] = [];
    if (!recommended.primary) {
      problems.push(`No Flash model passed ${RELIABILITY_CALLS} test calls in a row.`);
    } else if (!recommended.fallback) {
      problems.push("Only one model is reliable, so there is no fallback to recommend.");
    }
    for (const [name, id] of Object.entries(configured)) {
      if (!id) problems.push(`${name} is not set.`);
      else if (!byModel.get(id)?.reliable) problems.push(`${name}=${id} is not reliable.`);
    }
    if (problems.length > 0) {
      const set = [
        recommended.primary && `GEMINI_MODEL=${recommended.primary}`,
        recommended.fallback && `GEMINI_FALLBACK_MODEL=${recommended.fallback}`,
      ].filter(Boolean);
      const reliableNow = reliability.filter((r) => r.reliable).map((r) => r.model);
      const hint = !recommended.primary
        ? "No Flash model is reliable right now (see each model's last error under reliability: busy, quota or timeout). " +
          (reliableNow.length
            ? `Reliable right now: ${reliableNow.join(", ")}. `
            : "No candidate is reliable right now. ") +
          "Gemini overload is usually temporary: run /api/health again later."
        : `Set ${set.join(" and ")}.`;
      throw new CheckFailure(problems.join(" "), { detail, hint });
    }
    return { detail };
  });
}

function formatModelTable(models: GeminiModelSummary[]): string {
  const rows = models.map(
    (m) => `  ${m.id.padEnd(40)} ${(m.displayName ?? "").padEnd(40)} ${m.supportedActions.join(", ")}`,
  );
  return [`[health] Gemini models available to this key (${models.length}):`, ...rows].join("\n");
}

export async function runHealthChecks({ deep = false }: { deep?: boolean } = {}): Promise<HealthReport> {
  const missing = findMissingEnvVars(process.env);
  const warnings = findEnvFormatWarnings(process.env);

  const [database, supabase, gemini] = await Promise.all([
    checkDatabase(),
    checkSupabase(),
    deep ? checkGeminiDeep() : checkGeminiBasic(),
  ]);

  const allOk = missing.length === 0 && [database, supabase, gemini].every((c) => c.status === "OK");

  return {
    status: allOk ? "OK" : "FAIL",
    mode: deep ? "deep" : "basic",
    checkedAt: new Date().toISOString(),
    env: { status: missing.length === 0 ? "OK" : "FAIL", missing, warnings },
    checks: { database, supabase, gemini },
  };
}
