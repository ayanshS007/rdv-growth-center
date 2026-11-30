import "server-only";

import { type SupabaseClient, createClient } from "@supabase/supabase-js";

import { requireEnv } from "@/lib/env";

let client: SupabaseClient | undefined;

/**
 * The app's only Supabase client. It authenticates with SUPABASE_SECRET_KEY,
 * which bypasses RLS, so it must never reach the browser: the `server-only`
 * import above makes the build fail if a client component imports this file.
 *
 * Every table keeps RLS on with no public policies, so the publishable key
 * alone can read nothing.
 */
export function getSupabaseAdmin(): SupabaseClient {
  if (!client) {
    const env = requireEnv("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY");
    client = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }
  return client;
}

/**
 * A client for app edits: the same secret key, plus the `x-edited-by` header so
 * the edit-log trigger names the editor. One per call (headers are fixed per client).
 */
export function getSupabaseAs(editedBy: string): SupabaseClient {
  const env = requireEnv("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY");
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { "x-edited-by": editedBy, "x-edit-source": "app" } },
  });
}
