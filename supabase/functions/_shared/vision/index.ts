// 02.12 phase 2 (ADR 0009): picks the register page reader from the server function's settings
// (Supabase → Edge Functions → Secrets). Each clinic must also turn AI reading on (its owner, in Import patients).
//   VISION_PROVIDER    off | anthropic | fake   (default: off, so no page leaves QlinicPal until the operator says so)
//   VISION_MODEL       the model (default claude-opus-5-5)
//   VISION_EFFORT      low | medium | high | xhigh | max (default medium)
//   ANTHROPIC_API_KEY  the key of an Anthropic account with zero data retention agreed (never in the code)
import { anthropicReader, type Effort, type MessagesClient } from "./anthropic.ts";
import { fakeReader } from "./fake.ts";
import type { PageReader } from "./provider.ts";

export * from "./provider.ts";
export { anthropicReader, DEFAULT_MODEL, errorCodeOf } from "./anthropic.ts";
export { fakeReader } from "./fake.ts";

export class VisionNotConfigured extends Error {
  constructor(what: string) {
    super(`Page reading not configured: ${what}`);
    this.name = "VisionNotConfigured";
  }
}

const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

/** The reader, or null when page reading is off for this installation. */
export function readerFromEnv(get: (name: string) => string | undefined,
  makeAnthropic: (apiKey: string) => MessagesClient): PageReader | null {
  const choice = (get("VISION_PROVIDER") ?? "off").toLowerCase();
  if (choice === "fake") return fakeReader();
  if (choice !== "anthropic") return null;
  const apiKey = get("ANTHROPIC_API_KEY");
  if (!apiKey) throw new VisionNotConfigured("ANTHROPIC_API_KEY");
  const effort = get("VISION_EFFORT") as Effort | undefined;
  return anthropicReader({ client: makeAnthropic(apiKey), model: get("VISION_MODEL") || undefined,
    effort: effort && EFFORTS.includes(effort) ? effort : undefined });
}
