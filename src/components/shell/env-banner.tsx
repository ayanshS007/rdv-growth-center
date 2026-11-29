import { TriangleAlert } from "lucide-react";
import { connection } from "next/server";

import { findMissingEnvVars, formatMissingEnvMessage } from "@/lib/env-schema";

/** A banner naming any missing environment variable. Renders nothing when all are set. */
export async function EnvBanner() {
  // Check at request time, not build time, so the banner reflects the running server.
  await connection();

  const missing = findMissingEnvVars(process.env);
  if (missing.length === 0) return null;

  return (
    <div
      role="alert"
      className="flex items-start gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p>{formatMissingEnvMessage(missing)}</p>
    </div>
  );
}
