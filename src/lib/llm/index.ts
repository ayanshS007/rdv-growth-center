import "server-only";

import { requireEnv } from "@/lib/env";
import { FallbackProvider } from "@/lib/llm/fallback";
import { GeminiProvider } from "@/lib/llm/gemini";

export * from "@/lib/llm/fallback";
export * from "@/lib/llm/types";

/**
 * The provider the Copilot uses: GEMINI_MODEL, retried twice on 503, then
 * GEMINI_FALLBACK_MODEL. Results carry `attempts` and a `notice` for the UI.
 *
 * To add Claude, implement `LlmProvider` in `lib/llm/claude.ts` and pass it
 * as `primary` or `fallback` here.
 */
export function getLlmProvider(): FallbackProvider {
  const env = requireEnv("GEMINI_API_KEY", "GEMINI_MODEL", "GEMINI_FALLBACK_MODEL");
  return new FallbackProvider({
    primary: new GeminiProvider({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL }),
    fallback: new GeminiProvider({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_FALLBACK_MODEL }),
  });
}
