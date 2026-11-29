import { connection } from "next/server";

import { runHealthChecks } from "@/lib/health/checks";

/**
 * GET /api/health: checks the database, the Supabase API and Gemini, and
 * reports each as OK or FAIL with the error. Returns 200 when everything is
 * OK and 503 otherwise. Values of secrets are never included.
 */
export async function GET() {
  // Always run at request time: never prerender a health check at build.
  await connection();

  const report = await runHealthChecks();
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
