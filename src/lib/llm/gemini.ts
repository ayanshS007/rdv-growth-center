import "server-only";

import {
  ApiError,
  type Content,
  FunctionCallingConfigMode,
  GoogleGenAI,
  type Part,
} from "@google/genai";

import { type GeminiModelSummary, toModelId } from "@/lib/llm/model-selection";
import {
  type LlmGenerateRequest,
  type LlmGenerateResult,
  type LlmMessage,
  type LlmProvider,
  type LlmToolCall,
  LlmError,
} from "@/lib/llm/types";

const PROVIDER_ID = "gemini";

/** Prefix for tool-call ids we generate when Gemini returns none. Never sent back to Gemini. */
const LOCAL_ID_PREFIX = "local:";

export const KEY_TYPE_UNSUPPORTED_HINT =
  "Google rejected this API key type (ACCESS_TOKEN_TYPE_UNSUPPORTED). First upgrade the SDK " +
  "(npm install @google/genai@latest). If it still fails, create an old-format API key in " +
  "Google Cloud Console and set it as GEMINI_API_KEY.";

const TOOL_CHOICE_MODE = {
  auto: FunctionCallingConfigMode.AUTO,
  required: FunctionCallingConfigMode.ANY,
  none: FunctionCallingConfigMode.NONE,
} as const;

export function toGeminiError(err: unknown): LlmError {
  if (err instanceof LlmError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new LlmError(message, {
    provider: PROVIDER_ID,
    status: err instanceof ApiError ? err.status : undefined,
    hint: message.includes("ACCESS_TOKEN_TYPE_UNSUPPORTED") ? KEY_TYPE_UNSUPPORTED_HINT : undefined,
    cause: err,
  });
}

/** Native Gemini API (generativelanguage.googleapis.com), not the OpenAI-compatible endpoint. */
function createClient(apiKey: string) {
  return new GoogleGenAI({ apiKey });
}

/** Every model the key can see, across all pages of the models list. */
export async function listGeminiModels(apiKey: string): Promise<GeminiModelSummary[]> {
  try {
    const pager = await createClient(apiKey).models.list({ config: { pageSize: 1000 } });
    const models: GeminiModelSummary[] = [];
    for await (const model of pager) {
      if (!model.name) continue;
      models.push({
        id: toModelId(model.name),
        displayName: model.displayName,
        supportedActions: model.supportedActions ?? [],
        inputTokenLimit: model.inputTokenLimit,
        outputTokenLimit: model.outputTokenLimit,
      });
    }
    return models;
  } catch (err) {
    throw toGeminiError(err);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGeminiContent(value: unknown): value is Content {
  return isPlainObject(value) && value.role === "model" && Array.isArray(value.parts);
}

function providerCallId(id: string): string | undefined {
  return id.startsWith(LOCAL_ID_PREFIX) ? undefined : id;
}

export function toGeminiContents(messages: LlmMessage[]): Content[] {
  return messages.map((message): Content => {
    switch (message.role) {
      case "user":
        return { role: "user", parts: [{ text: message.text }] };

      case "assistant": {
        // Replay Gemini's own content verbatim so thought signatures survive.
        if (isGeminiContent(message.providerState)) return message.providerState;
        const parts: Part[] = [];
        if (message.text) parts.push({ text: message.text });
        for (const call of message.toolCalls) {
          parts.push({ functionCall: { id: providerCallId(call.id), name: call.name, args: call.args } });
        }
        return { role: "model", parts };
      }

      case "tool":
        return {
          role: "user",
          parts: message.results.map((result) => ({
            functionResponse: {
              id: providerCallId(result.callId),
              name: result.name,
              // Gemini requires an object here, so wrap scalars and arrays.
              response: isPlainObject(result.output) ? result.output : { result: result.output },
            },
          })),
        };
    }
  });
}

export class GeminiProvider implements LlmProvider {
  readonly id = PROVIDER_ID;
  readonly model: string;
  private readonly client: GoogleGenAI;

  constructor(options: { apiKey: string; model: string }) {
    this.model = options.model;
    this.client = createClient(options.apiKey);
  }

  async generate(request: LlmGenerateRequest): Promise<LlmGenerateResult> {
    const hasTools = Boolean(request.tools?.length);

    let response;
    try {
      response = await this.client.models.generateContent({
        model: this.model,
        contents: toGeminiContents(request.messages),
        config: {
          systemInstruction: request.system,
          temperature: request.temperature,
          maxOutputTokens: request.maxOutputTokens,
          abortSignal: request.signal,
          tools: hasTools
            ? [
                {
                  functionDeclarations: request.tools!.map((tool) => ({
                    name: tool.name,
                    description: tool.description,
                    parametersJsonSchema: tool.parameters,
                  })),
                },
              ]
            : undefined,
          toolConfig: hasTools
            ? { functionCallingConfig: { mode: TOOL_CHOICE_MODE[request.toolChoice ?? "auto"] } }
            : undefined,
        },
      });
    } catch (err) {
      throw toGeminiError(err);
    }

    const candidate = response.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];

    const text = parts
      .filter((part) => part.text && !part.thought)
      .map((part) => part.text)
      .join("");

    const toolCalls: LlmToolCall[] = parts.flatMap((part, index) =>
      part.functionCall
        ? [
            {
              id: part.functionCall.id ?? `${LOCAL_ID_PREFIX}${part.functionCall.name}:${index}`,
              name: part.functionCall.name ?? "",
              args: part.functionCall.args ?? {},
            },
          ]
        : [],
    );

    return {
      provider: this.id,
      model: response.modelVersion ?? this.model,
      text,
      toolCalls,
      finishReason: candidate?.finishReason,
      usage: {
        inputTokens: response.usageMetadata?.promptTokenCount,
        outputTokens: response.usageMetadata?.candidatesTokenCount,
      },
      assistantMessage: {
        role: "assistant",
        text,
        toolCalls,
        providerState: candidate?.content,
      },
    };
  }
}
