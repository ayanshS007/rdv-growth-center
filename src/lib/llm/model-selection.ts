/**
 * Ranks the Gemini "Flash" models from the models list, newest first. The list
 * API does not say which models support function calling, so this module
 * removes variants known not to (image, TTS, live/audio, embeddings, and so
 * on). The health check then makes real function calls to decide which
 * candidate is reliable enough to use.
 */

export interface GeminiModelSummary {
  /** Model id without the "models/" prefix, e.g. "gemini-2.5-flash". */
  id: string;
  displayName?: string;
  supportedActions: string[];
  inputTokenLimit?: number;
  outputTokenLimit?: number;
}

export type ModelStability = "stable" | "preview" | "experimental";

/** "flash" is the main tier; "flash-lite" is the smaller tier, used only as a last-resort fallback. */
export type FlashTier = "flash" | "flash-lite";

export interface FlashCandidate {
  id: string;
  tier: FlashTier;
  /** Parsed from the id, e.g. "gemini-2.5-flash" -> [2, 5]. */
  version: [major: number, minor: number];
  stability: ModelStability;
  /** True for a moving alias such as "gemini-2.5-flash" (no pinned or dated suffix). */
  isAlias: boolean;
}

/** Suffix tokens for variants that are not general text + tool-calling models. */
const EXCLUDED_VARIANT_TOKENS = [
  "image",
  "tts",
  "audio",
  "native",
  "live",
  "transcribe",
  "embedding",
  "thinking",
  "computer",
  "robotics",
  "vision",
] as const;

const FLASH_ID = /^gemini-(\d+)(?:\.(\d+))?-flash((?:-[a-z0-9]+)*)$/;

export function toModelId(name: string): string {
  return name.startsWith("models/") ? name.slice("models/".length) : name;
}

/** Returns null when the id is not a general-purpose, versioned Gemini Flash or Flash-Lite model. */
export function parseFlashCandidate(model: GeminiModelSummary): FlashCandidate | null {
  if (!model.supportedActions.includes("generateContent")) return null;

  const match = FLASH_ID.exec(model.id);
  if (!match) return null;

  const [, major, minor = "0", suffix] = match;
  const tokens = suffix.split("-").filter(Boolean);
  if (tokens.some((t) => (EXCLUDED_VARIANT_TOKENS as readonly string[]).includes(t))) return null;

  const tier: FlashTier = tokens.includes("lite") ? "flash-lite" : "flash";
  const qualifiers = tokens.filter((t) => t !== "lite");

  const stability: ModelStability = qualifiers.some((t) => t.startsWith("exp"))
    ? "experimental"
    : qualifiers.includes("preview")
      ? "preview"
      : "stable";

  return {
    id: model.id,
    tier,
    version: [Number(major), Number(minor)],
    stability,
    isAlias: qualifiers.length === 0 || (qualifiers.length === 1 && qualifiers[0] === "preview"),
  };
}

const STABILITY_RANK: Record<ModelStability, number> = { stable: 0, preview: 1, experimental: 2 };

/**
 * Ranks candidates of one tier, best first:
 * 1. newest version (3.8 > 3.5 > 3 > 2.5);
 * 2. within a version, stable before preview before experimental;
 * 3. a moving alias before a pinned or dated build;
 * 4. then alphabetical, so the order is deterministic.
 */
export function rankFlashCandidates(
  models: GeminiModelSummary[],
  tier: FlashTier = "flash",
): FlashCandidate[] {
  return models
    .map(parseFlashCandidate)
    .filter((c): c is FlashCandidate => c !== null && c.tier === tier)
    .sort(
      (a, b) =>
        b.version[0] - a.version[0] ||
        b.version[1] - a.version[1] ||
        STABILITY_RANK[a.stability] - STABILITY_RANK[b.stability] ||
        Number(b.isAlias) - Number(a.isAlias) ||
        a.id.localeCompare(b.id),
    );
}

/**
 * Picks GEMINI_MODEL and GEMINI_FALLBACK_MODEL from reliability results.
 * Primary: the newest Flash model that is reliable. Fallback: the next
 * reliable Flash model, or the newest reliable Flash-Lite model if no other
 * Flash model is reliable.
 */
export function pickModels(
  ranked: { flash: FlashCandidate[]; flashLite: FlashCandidate[] },
  isReliable: (id: string) => boolean,
): { primary: string | null; fallback: string | null } {
  const primary = ranked.flash.find((c) => isReliable(c.id))?.id ?? null;
  const fallback =
    [...ranked.flash, ...ranked.flashLite].find((c) => c.id !== primary && isReliable(c.id))?.id ??
    null;
  return { primary, fallback };
}
