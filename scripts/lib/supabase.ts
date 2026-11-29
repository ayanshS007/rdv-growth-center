import { type SupabaseClient, createClient } from "@supabase/supabase-js";

import { readEnv } from "@/lib/env-schema";

/**
 * A Supabase API client for scripts, on SUPABASE_SECRET_KEY (HTTPS only, so
 * it works from Claude Code cloud sessions).
 *
 * Every request carries x-edit-source and x-edited-by. The edit-log trigger
 * reads them: rows written with x-edit-source "import" are not logged as edits.
 */
export function createScriptSupabase(headers: { editSource: string; editedBy: string }): {
  supabase: SupabaseClient;
  restUrl: string;
} {
  const env = readEnv(process.env, "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY");
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { "x-edit-source": headers.editSource, "x-edited-by": headers.editedBy } },
  });
  return { supabase, restUrl: `${env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/$/, "")}/rest/v1` };
}

/** Stops on 401/403 and names the exact endpoint; otherwise throws the API error. */
export function assertOk(
  result: { error: { message: string; code?: string } | null; status: number },
  endpoint: string,
): void {
  if (!result.error) return;
  if (result.status === 401 || result.status === 403) {
    console.error(`\nStopped: HTTP ${result.status} from ${endpoint}: ${result.error.message}`);
    process.exit(1);
  }
  throw new Error(`${endpoint} -> HTTP ${result.status}${result.error.code ? ` ${result.error.code}` : ""}: ${result.error.message}`);
}
