// The Anthropic page reader (Claude, Messages API with structured output), ADR 0009.
// The client is passed in (the function creates it from `npm:@anthropic-ai/sdk`), so this file has no SDK import and can be
// unit-tested with a stand-in. Use it only on an Anthropic account with zero data retention agreed (ADR 0009, open items):
// the request then is not kept and is never used for training.
import { cleanRows, instructions, ROWS_SCHEMA, type PageImage, type PageReader, type ReadResult } from "./provider.ts";

export const DEFAULT_MODEL = "claude-opus-5-5";

/** The part of the SDK client this reader uses (`client.messages.create`). */
export interface MessagesClient {
  // `object`, not Record<string, unknown>: the SDK's typed params (interfaces) are not assignable to an index signature.
  messages: { create(params: object): Promise<unknown> };
}

interface Answer {
  model?: string;
  stop_reason?: string | null;
  content?: { type: string; text?: string }[];
  usage?: { input_tokens?: number; output_tokens?: number };
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AnthropicConfig {
  client: MessagesClient;
  model?: string;
  effort?: Effort;
}

/** A provider failure as a code we can store and show; never the provider's own text. */
export function errorCodeOf(error: unknown): string {
  const status = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
  if (status === 429 || status === 529) return "AI_BUSY";
  if (status === 401 || status === 403) return "AI_NOT_CONFIGURED";
  if (status === 400 || status === 413) return "AI_REJECTED";
  if (typeof status === "number") return "AI_UNAVAILABLE";
  return "AI_UNAVAILABLE";
}

export function anthropicReader(config: AnthropicConfig): PageReader {
  const model = config.model || DEFAULT_MODEL;
  return {
    name: "anthropic",
    model,
    async read(page: PageImage): Promise<ReadResult> {
      let answer: Answer;
      try {
        answer = await config.client.messages.create({
          model,
          max_tokens: 16000,
          // Thinking stays at the model's default (adaptive); effort sets how hard it reads.
          output_config: { effort: config.effort ?? "medium", format: { type: "json_schema", schema: ROWS_SCHEMA } },
          system: instructions(page),
          messages: [{
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: page.mediaType, data: page.data } },
              { type: "text", text: "Transcribe this register page." },
            ],
          }],
        }) as Answer;
      } catch (error) {
        return { ok: false, errorCode: errorCodeOf(error) };
      }
      if (answer.stop_reason === "refusal") return { ok: false, errorCode: "AI_REFUSED" };
      if (answer.stop_reason === "max_tokens") return { ok: false, errorCode: "AI_TOO_LONG" };
      const json = answer.content?.find((block) => block.type === "text")?.text;
      let parsed: unknown;
      try {
        parsed = json ? JSON.parse(json) : null;
      } catch {
        parsed = null;
      }
      const rows = cleanRows(parsed);
      if (!rows) return { ok: false, errorCode: "UNREADABLE" };
      return { ok: true, rows, model: answer.model ?? model, inputTokens: answer.usage?.input_tokens ?? 0,
        outputTokens: answer.usage?.output_tokens ?? 0 };
    },
  };
}
