import { describe, expect, it } from "vitest";

import {
  DEFAULT_RETRY_POLICY,
  FallbackProvider,
  backoffDelayMs,
  describeModelNotice,
  isModelBusyError,
} from "@/lib/llm/fallback";
import { type LlmGenerateResult, type LlmProvider, LlmError } from "@/lib/llm/types";

const BUSY = () => new LlmError('{"error":{"code":503,"status":"UNAVAILABLE"}}', { provider: "fake", status: 503 });

/** A provider that plays back a script: an Error to throw, or "ok" to answer. */
function scripted(model: string, script: Array<"ok" | Error>) {
  let calls = 0;
  const provider: LlmProvider & { calls: () => number } = {
    id: "fake",
    model,
    calls: () => calls,
    async generate(): Promise<LlmGenerateResult> {
      const step = script[Math.min(calls, script.length - 1)];
      calls++;
      if (step instanceof Error) throw step;
      return {
        provider: "fake",
        model,
        text: `answer from ${model}`,
        toolCalls: [],
        assistantMessage: { role: "assistant", text: `answer from ${model}`, toolCalls: [] },
      };
    },
  };
  return provider;
}

function makeProvider(primary: LlmProvider, fallback: LlmProvider | null) {
  const delays: number[] = [];
  const provider = new FallbackProvider({
    primary,
    fallback,
    sleep: async (ms) => void delays.push(ms),
    random: () => 0,
  });
  return { provider, delays };
}

const REQUEST = { messages: [{ role: "user" as const, text: "hi" }] };

describe("FallbackProvider", () => {
  it("answers on the first try with no notice", async () => {
    const primary = scripted("primary", ["ok"]);
    const { provider, delays } = makeProvider(primary, scripted("fallback", ["ok"]));

    const result = await provider.generate(REQUEST);

    expect(result.text).toBe("answer from primary");
    expect(result.notice).toBeNull();
    expect(result.usedFallback).toBe(false);
    expect(delays).toEqual([]);
  });

  it("retries a 503 on the primary with backoff and notes it", async () => {
    const primary = scripted("primary", [BUSY(), BUSY(), "ok"]);
    const { provider, delays } = makeProvider(primary, scripted("fallback", ["ok"]));

    const result = await provider.generate(REQUEST);

    expect(result.text).toBe("answer from primary");
    expect(primary.calls()).toBe(3);
    expect(delays).toEqual([1000, 2000]);
    expect(result.notice).toBe("Model busy, retried 2 times.");
  });

  it("switches to the fallback after the primary is busy three times", async () => {
    const primary = scripted("primary", [BUSY()]);
    const fallback = scripted("fallback", ["ok"]);
    const { provider, delays } = makeProvider(primary, fallback);

    const result = await provider.generate(REQUEST);

    expect(primary.calls()).toBe(3); // first try + 2 retries
    expect(fallback.calls()).toBe(1);
    expect(delays).toEqual([1000, 2000]);
    expect(result.usedFallback).toBe(true);
    expect(result.text).toBe("answer from fallback");
    expect(result.notice).toBe("Model busy, retried. Answered by the fallback model (fallback).");
    expect(result.attempts.map((a) => `${a.role}:${a.outcome}`)).toEqual([
      "primary:busy",
      "primary:busy",
      "primary:busy",
      "fallback:ok",
    ]);
  });

  it("does not retry errors other than 503", async () => {
    const primary = scripted("primary", [new LlmError("bad request", { provider: "fake", status: 400 })]);
    const fallback = scripted("fallback", ["ok"]);
    const { provider } = makeProvider(primary, fallback);

    await expect(provider.generate(REQUEST)).rejects.toThrow("bad request");
    expect(primary.calls()).toBe(1);
    expect(fallback.calls()).toBe(0);
  });

  it("throws a 503 LlmError listing every attempt when both models stay busy", async () => {
    const { provider } = makeProvider(scripted("primary", [BUSY()]), scripted("fallback", [BUSY()]));

    const error = await provider.generate(REQUEST).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LlmError);
    expect((error as LlmError).status).toBe(503);
    expect((error as { attempts: unknown[] }).attempts).toHaveLength(6);
  });
});

describe("retry helpers", () => {
  it("doubles the backoff and caps it", () => {
    const noJitter = () => 0;
    expect(backoffDelayMs(1, DEFAULT_RETRY_POLICY, noJitter)).toBe(1000);
    expect(backoffDelayMs(2, DEFAULT_RETRY_POLICY, noJitter)).toBe(2000);
    expect(backoffDelayMs(10, DEFAULT_RETRY_POLICY, noJitter)).toBe(8000);
    expect(backoffDelayMs(1, DEFAULT_RETRY_POLICY, () => 1)).toBe(1250);
  });

  it("recognises a Gemini 503 by status or by its error body", () => {
    expect(isModelBusyError(BUSY())).toBe(true);
    expect(isModelBusyError(new Error('{"error":{"code":503,"status":"UNAVAILABLE"}}'))).toBe(true);
    expect(isModelBusyError(new LlmError("quota", { provider: "fake", status: 429 }))).toBe(false);
  });

  it("writes a one-retry note", () => {
    expect(
      describeModelNotice([
        { model: "m", role: "primary", outcome: "busy", durationMs: 1 },
        { model: "m", role: "primary", outcome: "ok", durationMs: 1 },
      ]),
    ).toBe("Model busy, retried once.");
  });
});
