import "server-only";

import { type EnvVarName, readEnv } from "@/lib/env-schema";

export { MissingEnvError, REQUIRED_ENV_VARS, type EnvVarName } from "@/lib/env-schema";

/**
 * Returns the named environment variables, trimmed. Throws MissingEnvError
 * naming each one that is unset or blank.
 *
 * Each subsystem asks only for what it uses, so one missing variable (say,
 * GEMINI_FALLBACK_MODEL) does not take down the database or Supabase.
 */
export function requireEnv<const N extends EnvVarName>(...names: N[]): Record<N, string> {
  return readEnv(process.env, ...names);
}
