import { readEnv } from "@/lib/env-schema";
import { createPostgresRunner } from "@/lib/db/postgres-runner";
import { type SqlRunner, SqlRunnerError, createManagementApiRunner } from "@/lib/db/sql-runner";

export type RunnerVia = SqlRunner["via"];

/**
 * Picks how scripts reach the database:
 * - "management-api" (default when SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF
 *   are set): HTTPS, works from Claude Code cloud sessions;
 * - "postgres": DATABASE_URL, for a laptop or CI.
 *
 * timeoutMs and retries apply to the Management API runner (default 120 s, 3
 * retries on 429/5xx); pass retries: 0 for a statement that must not run twice.
 */
export async function createRunnerFromEnv(
  via?: RunnerVia,
  options: { timeoutMs?: number; retries?: number } = {},
): Promise<SqlRunner> {
  const env = process.env;
  const chosen: RunnerVia =
    via ?? (env.SUPABASE_ACCESS_TOKEN?.trim() && env.SUPABASE_PROJECT_REF?.trim() ? "management-api" : "postgres");

  if (chosen === "management-api") {
    const { SUPABASE_ACCESS_TOKEN, SUPABASE_PROJECT_REF } = readEnv(
      env,
      "SUPABASE_ACCESS_TOKEN",
      "SUPABASE_PROJECT_REF",
    );
    return createManagementApiRunner({
      accessToken: SUPABASE_ACCESS_TOKEN,
      projectRef: SUPABASE_PROJECT_REF,
      timeoutMs: options.timeoutMs,
      retries: options.retries,
    });
  }
  return createPostgresRunner(readEnv(env, "DATABASE_URL").DATABASE_URL);
}

export function parseViaFlag(argv: string[]): RunnerVia | undefined {
  const flag = argv.find((a) => a.startsWith("--via="));
  if (!flag) return undefined;
  const value = flag.slice("--via=".length);
  if (value !== "management-api" && value !== "postgres") {
    throw new Error(`--via must be "management-api" or "postgres", not "${value}"`);
  }
  return value;
}

/** Prints a failure and exits. A 401/403 names the exact endpoint, as the runbook requires. */
export function exitWithError(err: unknown): never {
  if (err instanceof SqlRunnerError && err.authFailure) {
    console.error(`\nStopped: the access token was rejected.\n  ${err.message}`);
  } else {
    console.error(`\nFailed: ${err instanceof Error ? err.message : String(err)}`);
  }
  process.exit(1);
}
