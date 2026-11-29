import { describe, expect, it } from "vitest";

import {
  type GeminiModelSummary,
  parseFlashCandidate,
  pickModels,
  rankFlashCandidates,
} from "@/lib/llm/model-selection";

const GENERATE = ["generateContent", "countTokens"];
const model = (id: string, supportedActions = GENERATE): GeminiModelSummary => ({
  id,
  supportedActions,
});

// Ids from a real models list, shuffled, plus a few shapes the list has used before.
const MODELS = [
  model("gemini-2.5-flash"),
  model("gemini-3.6-flash"),
  model("gemini-2.5-flash-lite"),
  model("gemini-2.5-flash-image"),
  model("gemini-3.1-flash-lite"),
  model("gemini-3.8-flash"),
  model("gemini-3.1-flash-tts-preview"),
  model("gemini-omni-flash-preview"),
  model("gemini-3.5-flash-lite"),
  model("gemini-3-flash-preview"),
  model("gemini-3.7-flash"),
  model("gemini-2.5-pro"),
  model("gemini-embedding-001", ["embedContent"]),
  model("gemini-2.0-flash-001"),
  model("gemini-2.0-flash-live-001"),
];

describe("rankFlashCandidates", () => {
  it("ranks Flash models newest first and leaves out other variants", () => {
    expect(rankFlashCandidates(MODELS).map((c) => c.id)).toEqual([
      "gemini-3.8-flash",
      "gemini-3.7-flash",
      "gemini-3.6-flash",
      "gemini-3-flash-preview",
      "gemini-2.5-flash",
      "gemini-2.0-flash-001",
    ]);
  });

  it("ranks Flash-Lite models separately", () => {
    expect(rankFlashCandidates(MODELS, "flash-lite").map((c) => c.id)).toEqual([
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-2.5-flash-lite",
    ]);
  });

  it("puts stable before preview, and an alias before a pinned build, within one version", () => {
    const ids = rankFlashCandidates([
      model("gemini-4-flash-preview"),
      model("gemini-4-flash-001"),
      model("gemini-4-flash"),
    ]).map((c) => c.id);
    expect(ids).toEqual(["gemini-4-flash", "gemini-4-flash-001", "gemini-4-flash-preview"]);
  });

  it("ignores models that cannot generate content", () => {
    expect(parseFlashCandidate(model("gemini-9-flash", ["embedContent"]))).toBeNull();
  });
});

describe("pickModels", () => {
  const ranked = {
    flash: rankFlashCandidates(MODELS, "flash"),
    flashLite: rankFlashCandidates(MODELS, "flash-lite"),
  };

  it("skips the newest model when it is not reliable", () => {
    const reliable = new Set(["gemini-3.7-flash", "gemini-3.6-flash"]);
    expect(pickModels(ranked, (id) => reliable.has(id))).toEqual({
      primary: "gemini-3.7-flash",
      fallback: "gemini-3.6-flash",
    });
  });

  it("falls back to Flash-Lite when only one Flash model is reliable", () => {
    const reliable = new Set(["gemini-3.8-flash", "gemini-3.1-flash-lite"]);
    expect(pickModels(ranked, (id) => reliable.has(id))).toEqual({
      primary: "gemini-3.8-flash",
      fallback: "gemini-3.1-flash-lite",
    });
  });

  it("recommends nothing when no model is reliable", () => {
    expect(pickModels(ranked, () => false)).toEqual({ primary: null, fallback: null });
  });
});
