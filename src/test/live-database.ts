import { readEnv } from "@/lib/env-schema";
import { type SqlRunner, createManagementApiRunner } from "@/lib/db/sql-runner";

/**
 * Live-database tests run against the Supabase project in the environment.
 * Without its keys (a laptop without .env.local, CI without secrets) they
 * are skipped, never faked. In a Claude Code cloud session run them with
 * NODE_USE_ENV_PROXY=1 (Node's fetch ignores the HTTPS proxy without it).
 */
const has = (...names: string[]) => names.every((n) => Boolean(process.env[n]?.trim()));

/** The app's path: PostgREST with the secret key. */
export const HAS_SUPABASE_API = has("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY");

/** SQL over the Management API (for helpers that the API does not expose). */
export const HAS_MANAGEMENT_API = has("SUPABASE_ACCESS_TOKEN", "SUPABASE_PROJECT_REF");

export function managementRunner(): SqlRunner {
  const env = readEnv(process.env, "SUPABASE_ACCESS_TOKEN", "SUPABASE_PROJECT_REF");
  return createManagementApiRunner({ accessToken: env.SUPABASE_ACCESS_TOKEN, projectRef: env.SUPABASE_PROJECT_REF });
}
