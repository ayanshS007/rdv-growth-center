/**
 * Provider-neutral LLM interface. The Copilot talks only to `LlmProvider`, so
 * Gemini can be swapped for Claude (or anything with tool calling) by adding
 * one implementation file and changing `getLlmProvider()`.
 */

/** A JSON Schema object describing a tool's arguments. */
export type JsonSchema = {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  [key: string]: unknown;
};

export interface LlmToolDefinition {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export interface LlmToolCall {
  /** Provider-issued id when there is one, otherwise a generated one. */
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface LlmToolResult {
  callId: string;
  name: string;
  /** Any JSON-serialisable value the tool returned. */
  output: unknown;
}

export type LlmMessage =
  | { role: "user"; text: string }
  | {
      role: "assistant";
      text: string;
      toolCalls: LlmToolCall[];
      /**
       * Opaque provider data that must be replayed verbatim on the next turn
       * (for example Gemini's thought signatures on function calls). Only the
       * provider that produced it reads it.
       */
      providerState?: unknown;
    }
  | { role: "tool"; results: LlmToolResult[] };

export type AssistantMessage = Extract<LlmMessage, { role: "assistant" }>;

export interface LlmGenerateRequest {
  system?: string;
  messages: LlmMessage[];
  tools?: LlmToolDefinition[];
  /** "auto": model decides; "required": must call a tool; "none": text only. */
  toolChoice?: "auto" | "required" | "none";
  temperature?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
}

export interface LlmGenerateResult {
  provider: string;
  model: string;
  text: string;
  toolCalls: LlmToolCall[];
  finishReason?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  /** Append this to `messages` to continue the conversation. */
  assistantMessage: AssistantMessage;
}

export interface LlmProvider {
  readonly id: string;
  readonly model: string;
  generate(request: LlmGenerateRequest): Promise<LlmGenerateResult>;
}

export class LlmError extends Error {
  readonly provider: string;
  readonly status?: number;
  readonly hint?: string;

  constructor(
    message: string,
    options: { provider: string; status?: number; hint?: string; cause?: unknown },
  ) {
    super(message, { cause: options.cause });
    this.name = "LlmError";
    this.provider = options.provider;
    this.status = options.status;
    this.hint = options.hint;
  }
}
