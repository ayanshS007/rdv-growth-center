/**
 * Runs once when the Next.js server starts. It validates the environment and
 * prints a clear error naming any missing variable. It does not crash the
 * server: the UI shows the same message in a banner, and /api/health reports
 * it, so the problem is visible wherever you look first.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { findMissingEnvVars, findEnvFormatWarnings, formatMissingEnvMessage } = await import(
    "@/lib/env-schema"
  );

  const missing = findMissingEnvVars(process.env);
  if (missing.length > 0) {
    console.error(`\n[env] ${formatMissingEnvMessage(missing)}\n`);
  }
  for (const warning of findEnvFormatWarnings(process.env)) {
    console.warn(`[env] ${warning}`);
  }
}
