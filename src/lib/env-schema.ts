/**
 * Names of the environment variables the app needs, plus pure helpers that
 * check them. This module never reads or returns a value, only names, so it
 * is safe to import anywhere (instrumentation, tests, the health route).
 *
 * Server code that needs the actual values uses `requireEnv()` from `@/lib/env`;
 * scripts use `readEnv(process.env, ...)`.
 */

export const REQUIRED_ENV_VARS = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_ACCESS_TOKEN",
  "SUPABASE_PROJECT_REF",
  "GEMINI_API_KEY",
  "GEMINI_MODEL",
  "GEMINI_FALLBACK_MODEL",
] as const;

/**
 * Variables only some paths need, so a missing one is not an error:
 * DATABASE_URL lets scripts/db/apply.ts run over Postgres from a laptop or CI;
 * HEALTH_TOKEN unlocks /api/health?deep=1.
 */
export const OPTIONAL_ENV_VARS = ["DATABASE_URL", "HEALTH_TOKEN"] as const;

export type RequiredEnvVarName = (typeof REQUIRED_ENV_VARS)[number];
export type EnvVarName = RequiredEnvVarName | (typeof OPTIONAL_ENV_VARS)[number];
export type Env = Record<RequiredEnvVarName, string>;
type EnvSource = Record<string, string | undefined>;

/**
 * Returns the named variables from `source`, trimmed. Throws MissingEnvError
 * naming each one that is unset or blank. Never includes a value in an error.
 */
export function readEnv<const N extends EnvVarName>(source: EnvSource, ...names: N[]): Record<N, string> {
  const missing = names.filter((name) => !source[name]?.trim());
  if (missing.length > 0) throw new MissingEnvError(missing);
  return Object.fromEntries(names.map((name) => [name, source[name]!.trim()])) as Record<N, string>;
}

/** Returns the required variables that are unset or blank, in declaration order. */
export function findMissingEnvVars(source: EnvSource): RequiredEnvVarName[] {
  return REQUIRED_ENV_VARS.filter((name) => !source[name]?.trim());
}

export function formatMissingEnvMessage(missing: readonly EnvVarName[]): string {
  const plural = missing.length === 1 ? "" : "s";
  return (
    `Missing required environment variable${plural}: ${missing.join(", ")}. ` +
    `Set ${missing.length === 1 ? "it" : "them"} in .env.local (local) or in the Vercel project settings (production). ` +
    `.env.example lists every variable the app needs.`
  );
}

export class MissingEnvError extends Error {
  readonly missing: readonly EnvVarName[];

  constructor(missing: readonly EnvVarName[]) {
    super(formatMissingEnvMessage(missing));
    this.name = "MissingEnvError";
    this.missing = missing;
  }
}

/**
 * Format checks that catch common copy-paste mistakes (old Supabase key types,
 * a non-Postgres URL). They inspect prefixes only and never echo a value.
 */
export function findEnvFormatWarnings(source: EnvSource): string[] {
  const warnings: string[] = [];
  const has = (name: EnvVarName) => Boolean(source[name]?.trim());
  const startsWith = (name: EnvVarName, prefixes: string[]) =>
    prefixes.some((p) => source[name]!.trim().startsWith(p));

  if (has("NEXT_PUBLIC_SUPABASE_URL") && !startsWith("NEXT_PUBLIC_SUPABASE_URL", ["https://"])) {
    warnings.push("NEXT_PUBLIC_SUPABASE_URL should start with https://");
  }
  if (
    has("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY") &&
    !startsWith("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", ["sb_publishable_"])
  ) {
    warnings.push(
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY should be a new-style key (sb_publishable_...), not the legacy anon key",
    );
  }
  if (has("SUPABASE_SECRET_KEY") && !startsWith("SUPABASE_SECRET_KEY", ["sb_secret_"])) {
    warnings.push(
      "SUPABASE_SECRET_KEY should be a new-style key (sb_secret_...), not the legacy service_role key",
    );
  }
  if (has("DATABASE_URL") && !startsWith("DATABASE_URL", ["postgres://", "postgresql://"])) {
    warnings.push("DATABASE_URL should start with postgresql:// (use the session pooler string)");
  }
  if (has("SUPABASE_PROJECT_REF") && has("NEXT_PUBLIC_SUPABASE_URL")) {
    let urlRef: string | undefined;
    try {
      urlRef = new URL(source.NEXT_PUBLIC_SUPABASE_URL!.trim()).hostname.split(".")[0];
    } catch {
      urlRef = undefined;
    }
    if (urlRef && urlRef !== source.SUPABASE_PROJECT_REF!.trim()) {
      warnings.push("SUPABASE_PROJECT_REF does not match the project in NEXT_PUBLIC_SUPABASE_URL");
    }
  }
  if (
    has("GEMINI_MODEL") &&
    has("GEMINI_FALLBACK_MODEL") &&
    source.GEMINI_MODEL!.trim() === source.GEMINI_FALLBACK_MODEL!.trim()
  ) {
    warnings.push("GEMINI_FALLBACK_MODEL should be a different model from GEMINI_MODEL");
  }
  return warnings;
}
