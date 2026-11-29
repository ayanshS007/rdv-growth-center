/**
 * Retry and fallback for a busy model. A 503 ("model busy") from the primary
 * model is retried twice with exponential backoff. If it is still busy, the
 * request switches to the fallback model with the same policy. Every attempt
 * is recorded on the result, so the UI can show a short "model busy, retried"
 * note instead of an error.
 *
 * An attempt that times out counts as busy too: an overloaded Gemini model
 * sometimes holds the request open instead of answering 503.
 *
 * Any other error (bad request, auth, quota) is thrown at once.
 */

import {
  type LlmGenerateRequest,
  type LlmGenerateResult,
  type LlmProvider,
  LlmError,
} from "@/lib/llm/types";

export interface RetryPolicy {
  /** Retries after the first attempt, per model. */
  retries: number;
  /** Delay before the first retry; doubles on each retry after that. */
  baseDelayMs: number;
  maxDelayMs: number;
  /** An attempt that takes longer than this is aborted and counted as busy. */
  attemptTimeoutMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  retries: 2,
  baseDelayMs: 1_000,
  maxDelayMs: 8_000,
  attemptTimeoutMs: 30_000,
};

export type AttemptOutcome = "ok" | "busy" | "timeout" | "error";

export interface LlmAttempt {
  model: string;
  role: "primary" | "fallback";
  outcome: AttemptOutcome;
  durationMs: number;
  error?: string;
}

export interface ResilientGenerateResult extends LlmGenerateResult {
  attempts: LlmAttempt[];
  usedFallback: boolean;
  /** Short note for the UI when the answer needed retries or the fallback, else null. */
  notice: string | null;
}

export function isModelBusyError(err: unknown): boolean {
  if (err instanceof LlmError && err.status === 503) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /"status"\s*:\s*"UNAVAILABLE"|"code"\s*:\s*503\b/.test(message);
}

/** Exponential backoff with up to 25% jitter: ~1 s, then ~2 s, capped at maxDelayMs. */
export function backoffDelayMs(retry: number, policy: RetryPolicy, random = Math.random): number {
  const exponential = Math.min(policy.baseDelayMs * 2 ** (retry - 1), policy.maxDelayMs);
  return Math.round(exponential * (1 + 0.25 * random()));
}

/** The note the UI shows, or null when the first attempt answered. */
export function describeModelNotice(attempts: LlmAttempt[]): string | null {
  const answered = attempts.at(-1);
  if (!answered || answered.outcome !== "ok" || attempts.length === 1) return null;
  if (answered.role === "fallback") {
    return `Model busy, retried. Answered by the fallback model (${answered.model}).`;
  }
  const retries = attempts.length - 1;
  return `Model busy, retried ${retries === 1 ? "once" : `${retries} times`}.`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

export interface FallbackProviderOptions {
  primary: LlmProvider;
  fallback?: LlmProvider | null;
  policy?: RetryPolicy;
  /** Injectable for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

export class FallbackProvider implements LlmProvider {
  readonly id: string;
  readonly model: string;
  private readonly options: Required<Omit<FallbackProviderOptions, "fallback">> & {
    fallback: LlmProvider | null;
  };

  constructor(options: FallbackProviderOptions) {
    this.id = options.primary.id;
    this.model = options.primary.model;
    this.options = {
      primary: options.primary,
      fallback: options.fallback ?? null,
      policy: options.policy ?? DEFAULT_RETRY_POLICY,
      sleep: options.sleep ?? sleep,
      random: options.random ?? Math.random,
      now: options.now ?? (() => performance.now()),
    };
  }

  async generate(request: LlmGenerateRequest): Promise<ResilientGenerateResult> {
    const { primary, fallback, policy, now, random } = this.options;
    const attempts: LlmAttempt[] = [];
    const chain = [
      { provider: primary, role: "primary" as const },
      ...(fallback ? [{ provider: fallback, role: "fallback" as const }] : []),
    ];

    for (const { provider, role } of chain) {
      for (let attempt = 0; attempt <= policy.retries; attempt++) {
        if (attempt > 0) {
          await this.options.sleep(backoffDelayMs(attempt, policy, random), request.signal);
        }

        const timeout = AbortSignal.timeout(policy.attemptTimeoutMs);
        const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
        const started = now();
        try {
          const result = await provider.generate({ ...request, signal });
          attempts.push({ model: provider.model, role, outcome: "ok", durationMs: now() - started });
          return {
            ...result,
            attempts,
            usedFallback: role === "fallback",
            notice: describeModelNotice(attempts),
          };
        } catch (err) {
          // The caller cancelled: stop, do not retry.
          if (request.signal?.aborted) throw err;

          const outcome: AttemptOutcome = timeout.aborted
            ? "timeout"
            : isModelBusyError(err)
              ? "busy"
              : "error";
          attempts.push({
            model: provider.model,
            role,
            outcome,
            durationMs: now() - started,
            error: err instanceof Error ? err.message : String(err),
          });
          if (outcome === "error") throw err;
        }
      }
    }

    throw Object.assign(
      new LlmError(
        `All models are busy: ${chain.map((c) => c.provider.model).join(" and ")} returned 503 or timed out on every attempt.`,
        { provider: this.id, status: 503 },
      ),
      { attempts },
    );
  }
}
