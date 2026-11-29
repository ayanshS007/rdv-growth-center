import { describe, expect, it } from "vitest";

import {
  REQUIRED_ENV_VARS,
  findEnvFormatWarnings,
  findMissingEnvVars,
  formatMissingEnvMessage,
} from "@/lib/env-schema";

const COMPLETE = {
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
  SUPABASE_SECRET_KEY: "sb_secret_x",
  DATABASE_URL: "postgresql://user@host:5432/postgres",
  GEMINI_API_KEY: "AQ.x",
  GEMINI_MODEL: "gemini-a-flash",
  GEMINI_FALLBACK_MODEL: "gemini-b-flash",
};

describe("env validation", () => {
  it("passes when every variable is set", () => {
    expect(findMissingEnvVars(COMPLETE)).toEqual([]);
    expect(findEnvFormatWarnings(COMPLETE)).toEqual([]);
  });

  it("names each missing or blank variable", () => {
    const missing = findMissingEnvVars({ ...COMPLETE, DATABASE_URL: "  ", GEMINI_FALLBACK_MODEL: undefined });
    expect(missing).toEqual(["DATABASE_URL", "GEMINI_FALLBACK_MODEL"]);
    expect(formatMissingEnvMessage(missing)).toMatch(
      /^Missing required environment variables: DATABASE_URL, GEMINI_FALLBACK_MODEL\./,
    );
  });

  it("lists every variable when none is set", () => {
    expect(findMissingEnvVars({})).toEqual([...REQUIRED_ENV_VARS]);
  });

  it("flags legacy Supabase keys and a fallback equal to the primary", () => {
    const warnings = findEnvFormatWarnings({
      ...COMPLETE,
      SUPABASE_SECRET_KEY: "eyJhbGciOi...",
      GEMINI_FALLBACK_MODEL: COMPLETE.GEMINI_MODEL,
    });
    expect(warnings).toHaveLength(2);
    expect(warnings.join(" ")).toMatch(/sb_secret_/);
    expect(warnings.join(" ")).toMatch(/different model/);
  });
});
