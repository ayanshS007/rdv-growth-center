import { createHash, timingSafeEqual } from "node:crypto";

import { connection } from "next/server";

import { runHealthChecks } from "@/lib/health/checks";

/**
 * GET /api/health: checks the database (Management API `select 1`), the
 * Supabase API and Gemini, and reports each as OK or FAIL with the error.
 * Returns 200 when everything is OK and 503 otherwise. Secret values are
 * never included.
 *
 * - Default: makes at most one Gemini call (a test call to GEMINI_MODEL).
 * - `?deep=1` with header `x-health-token: <HEALTH_TOKEN>`: also lists the
 *   Gemini models and runs the reliability probe that recommends
 *   GEMINI_MODEL and GEMINI_FALLBACK_MODEL (about 25 small Gemini calls).
 */
export async function GET(request: Request) {
  // Always run at request time: never prerender a health check at build.
  await connection();

  const deep = new URL(request.url).searchParams.get("deep") === "1";
  if (deep) {
    const refusal = checkHealthToken(request.headers.get("x-health-token"));
    if (refusal) return refusal;
  }

  const report = await runHealthChecks({ deep });
  for (const [name, check] of Object.entries(report.checks)) {
    console.log(
      `[health] ${name}: ${check.status} (${check.durationMs} ms)${check.error ? ` - ${check.error}` : ""}`,
    );
  }

  return Response.json(report, {
    status: report.status === "OK" ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Returns a refusal response unless the header matches HEALTH_TOKEN (compared in constant time). */
function checkHealthToken(provided: string | null): Response | null {
  const expected = process.env.HEALTH_TOKEN?.trim();
  const headers = { "Cache-Control": "no-store" };
  if (!expected) {
    return Response.json(
      { status: "FAIL", error: "Deep checks are disabled: HEALTH_TOKEN is not set on the server." },
      { status: 403, headers },
    );
  }
  if (!provided || !timingSafeEqual(digest(provided.trim()), digest(expected))) {
    return Response.json(
      { status: "FAIL", error: "Deep checks need the header x-health-token with the value of HEALTH_TOKEN." },
      { status: 401, headers },
    );
  }
  return null;
}
