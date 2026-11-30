import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/server";

import { type Metrics, createMetrics, supabaseRpc } from "./engine";

let metrics: Metrics | undefined;

/**
 * The metrics layer for server code (pages, route handlers, Copilot tools):
 * the public.metrics_* SQL functions over PostgREST RPC with the secret key.
 * Results are not cached, so an edit shows up in the next call.
 */
export function getMetrics(): Metrics {
  metrics ??= createMetrics(supabaseRpc(getSupabaseAdmin()));
  return metrics;
}
