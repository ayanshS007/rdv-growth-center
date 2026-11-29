import { describe, expect, it } from "vitest";

import {
  MissingEnvError,
  REQUIRED_ENV_VARS,
  findEnvFormatWarnings,
  findMissingEnvVars,
  formatMissingEnvMessage,
  readEnv,
} from "@/lib/env-schema";

const COMPLETE = {
  NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
  SUPABASE_SECRET_KEY: "sb_secret_x",
  SUPABASE_ACCESS_TOKEN: "sbp_x",
  SUPABASE_PROJECT_REF: "abcdefgh",
  GEMINI_API_KEY: "AQ.x",
  GEMINI_MODEL: "gemini-a-flash",
  GEMINI_FALLBACK_MODEL: "gemini-b-flash",
};

describe("env validation", () => {
  it("passes when every required variable is set (DATABASE_URL and HEALTH_TOKEN are optional)", () => {
    expect(findMissingEnvVars(COMPLETE)).toEqual([]);
    expect(findEnvFormatWarnings(COMPLETE)).toEqual([]);
  });

  it("names each missing or blank variable", () => {
    const missing = findMissingEnvVars({ ...COMPLETE, SUPABASE_PROJECT_REF: "  ", GEMINI_FALLBACK_MODEL: undefined });
    expect(missing).toEqual(["SUPABASE_PROJECT_REF", "GEMINI_FALLBACK_MODEL"]);
    expect(formatMissingEnvMessage(missing)).toMatch(
      /^Missing required environment variables: SUPABASE_PROJECT_REF, GEMINI_FALLBACK_MODEL\./,
    );
  });

  it("lists every required variable when none is set", () => {
    expect(findMissingEnvVars({})).toEqual([...REQUIRED_ENV_VARS]);
  });

  it("flags legacy Supabase keys, a mismatched project ref and a fallback equal to the primary", () => {
    const warnings = findEnvFormatWarnings({
      ...COMPLETE,
      SUPABASE_SECRET_KEY: "eyJhbGciOi...",
      SUPABASE_PROJECT_REF: "zzzzzzzz",
      GEMINI_FALLBACK_MODEL: COMPLETE.GEMINI_MODEL,
    });
    expect(warnings).toHaveLength(3);
    expect(warnings.join(" ")).toMatch(/sb_secret_/);
    expect(warnings.join(" ")).toMatch(/SUPABASE_PROJECT_REF does not match/);
    expect(warnings.join(" ")).toMatch(/different model/);
  });
});

describe("readEnv", () => {
  it("returns trimmed values for the names asked", () => {
    expect(readEnv({ DATABASE_URL: " postgresql://x " }, "DATABASE_URL")).toEqual({ DATABASE_URL: "postgresql://x" });
  });

  it("throws MissingEnvError naming only what is missing, never a value", () => {
    const error = (() => {
      try {
        readEnv({ SUPABASE_ACCESS_TOKEN: "sbp_secret" }, "SUPABASE_ACCESS_TOKEN", "SUPABASE_PROJECT_REF");
      } catch (e) {
        return e as MissingEnvError;
      }
    })();
    expect(error).toBeInstanceOf(MissingEnvError);
    expect(error!.missing).toEqual(["SUPABASE_PROJECT_REF"]);
    expect(error!.message).not.toContain("sbp_secret");
  });
});
