import { describe, expect, it, vi } from "vitest";
import {
  anthropicReader, cleanRows, errorCodeOf, fakeReader, instructions, readerFromEnv, ROWS_SCHEMA, VisionNotConfigured,
  type PageReader,
} from "../../supabase/functions/_shared/vision/index";
import { handlePageRead, toBase64, validate, type Deps } from "../../supabase/functions/register-page-read/handler";

// 02.12 phase 2 (ADR 0009): the register page reader and its server function. Synthetic data only.
const ORG = "11111111-1111-4111-8111-111111111111";
const PAGE = "22222222-2222-4222-8222-222222222222";
const page = { data: "AAAA", mediaType: "image/jpeg" as const, countryCode: "CM", registerBook: "Livre 2", registerPage: "9" };

describe("what the reader answers is cleaned before it is stored", () => {
  it("keeps only template fields with values of the right kind", () => {
    const rows = cleanRows({ rows: [
      { record: { family_name: "  Exemple  ", given_names: "Synthé  Tique", sex: "F", date_of_birth: "1980-13", estimated_age_years: 41.5,
          phone: "+237 690 00 11 22", key_diagnoses: ["hypertension", "flu", "hypertension"], extra: "x" },
        confidence: { family_name: 1.4, given_names: 0.7, sex: 0.9, phone: -1, extra: 1 }, illegible: ["sex", "nope"] },
      { record: {}, confidence: {}, illegible: [] },
    ] })!;
    expect(rows).toEqual([{
      record: { family_name: "Exemple", given_names: "Synthé Tique", phone: "+237690001122", key_diagnoses: ["hypertension"] },
      confidence: { family_name: 1, given_names: 0.7, phone: 0 },
      illegible: ["sex"],
    }]);
    // Other conditions (TD-241): text kept as written, each once (case ignored), 2 to 80 characters, at most 5.
    const other = cleanRows({ rows: [{ record: { family_name: "Exemple", other_conditions: [" Goitre ", "goitre", "x", 3,
      "Ulcère  gastrique", "a2", "b3", "c4", "d5"] }, confidence: {}, illegible: [] }] })!;
    expect(other[0]!.record.other_conditions).toEqual(["Goitre", "Ulcère gastrique", "a2", "b3", "c4"]);
    expect(cleanRows("nonsense")).toBeNull();
    expect(cleanRows({ rows: Array.from({ length: 80 }, () => ({ record: { family_name: "A" } })) })).toHaveLength(60);
  });

  it("asks for every field, closed objects, and the clinic's country for phones", () => {
    const row = ROWS_SCHEMA.properties.rows.items;
    expect(row.properties.record.required).toHaveLength(14);
    expect(row.additionalProperties).toBe(false);
    expect(row.properties.record.additionalProperties).toBe(false);
    expect(instructions({ countryCode: "CM" })).toContain("country code of CM");
    expect(JSON.stringify(ROWS_SCHEMA)).not.toMatch(/minimum|maximum|minLength|maxLength/);
  });
});

describe("the Anthropic reader", () => {
  const answer = (over: Record<string, unknown> = {}) => ({
    model: "claude-opus-5-5", stop_reason: "end_turn", usage: { input_tokens: 6200, output_tokens: 4100 },
    content: [{ type: "text", text: JSON.stringify({ rows: [{ record: { family_name: "Exemple", given_names: "Lu", sex: "male" },
      confidence: { family_name: 0.9, given_names: 0.5, sex: 0.99 }, illegible: [] }] }) }],
    ...over,
  });

  it("sends the photo with a structured answer format and returns the rows and the tokens used", async () => {
    const create = vi.fn().mockResolvedValue(answer());
    const result = await anthropicReader({ client: { messages: { create } } }).read(page);
    expect(result).toMatchObject({ ok: true, model: "claude-opus-5-5", inputTokens: 6200, outputTokens: 4100 });
    const params = create.mock.calls[0]![0];
    expect(params.model).toBe("claude-opus-5-5");
    expect(params.output_config).toEqual({ effort: "medium", format: { type: "json_schema", schema: ROWS_SCHEMA } });
    expect(params).not.toHaveProperty("thinking");
    expect(params.messages[0].content[0]).toEqual({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } });
  });

  it("turns refusals, cut-off answers and provider errors into codes, never their text", async () => {
    const reader = (impl: () => Promise<unknown>) => anthropicReader({ client: { messages: { create: vi.fn(impl) } } });
    expect(await reader(() => Promise.resolve(answer({ stop_reason: "refusal" }))).read(page)).toEqual({ ok: false, errorCode: "AI_REFUSED" });
    expect(await reader(() => Promise.resolve(answer({ stop_reason: "max_tokens" }))).read(page)).toEqual({ ok: false, errorCode: "AI_TOO_LONG" });
    expect(await reader(() => Promise.resolve(answer({ content: [{ type: "text", text: "{oops" }] }))).read(page))
      .toEqual({ ok: false, errorCode: "UNREADABLE" });
    expect(await reader(() => Promise.reject(Object.assign(new Error("secret detail"), { status: 429 }))).read(page))
      .toEqual({ ok: false, errorCode: "AI_BUSY" });
    expect(errorCodeOf({ status: 401 })).toBe("AI_NOT_CONFIGURED");
    expect(errorCodeOf(new Error("network"))).toBe("AI_UNAVAILABLE");
  });
});

describe("choosing the reader", () => {
  const make = vi.fn(() => ({ messages: { create: vi.fn() } }));
  it("is off unless the operator chooses one", () => {
    expect(readerFromEnv(() => undefined, make)).toBeNull();
    expect(readerFromEnv((n) => (n === "VISION_PROVIDER" ? "fake" : undefined), make)!.name).toBe("fake");
    expect(() => readerFromEnv((n) => (n === "VISION_PROVIDER" ? "anthropic" : undefined), make)).toThrow(VisionNotConfigured);
    const env: Record<string, string> = { VISION_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test-key", VISION_MODEL: "claude-sonnet-5-5" };
    expect(readerFromEnv((n) => env[n], make)!.model).toBe("claude-sonnet-5-5");
  });
});

describe("the page reading function", () => {
  const claimed = { page_id: PAGE, storage_path: `org/${ORG}/imports/x/${PAGE}.jpg`, mime_type: "image/jpeg",
    register_book: "Livre 2", register_page: "9", claimed_at: "2026-12-18T10:00:00Z", country_code: "CM" };
  function deps(over: Partial<Deps> = {}, reader: PageReader | null = fakeReader()) {
    const adminRpc = vi.fn((name: string) => Promise.resolve(name === "save_page_extraction"
      ? { data: { page_id: PAGE, rows: 2 }, error: null } : { data: {}, error: null }));
    const d: Deps = {
      callerUserId: () => Promise.resolve("user-1"),
      callerRpc: vi.fn(() => Promise.resolve({ data: claimed, error: null })),
      adminRpc,
      download: vi.fn(() => Promise.resolve(new Uint8Array([1, 2, 3]))),
      reader: () => reader,
      ...over,
    };
    return d;
  }

  it("claims the page as the person, reads it, and saves the rows with the service key", async () => {
    const d = deps();
    expect(await handlePageRead({ organizationId: ORG, pageId: PAGE }, d))
      .toEqual({ status: 200, body: { page_id: PAGE, status: "read", rows: 2, provider: "fake" } });
    expect(d.callerRpc).toHaveBeenCalledWith("claim_import_page", { p_organization_id: ORG, p_page_id: PAGE });
    expect(d.download).toHaveBeenCalledWith(claimed.storage_path);
    const [name, params] = (d.adminRpc as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(name).toBe("save_page_extraction");
    expect(params).toMatchObject({ p_page_id: PAGE, p_claimed_at: claimed.claimed_at, p_model: "fake" });
  });

  it("refuses without sign-in, bad input, AI off or a refused claim, and sends nothing", async () => {
    expect((await handlePageRead({}, deps({ callerUserId: () => Promise.resolve(null) }))).status).toBe(401);
    expect(validate({ organizationId: ORG, pageId: "x" })).toBeNull();
    const off = deps({}, null);
    expect(await handlePageRead({ organizationId: ORG, pageId: PAGE }, off)).toEqual({ status: 409, body: { error: "AI_OFF" } });
    expect(off.callerRpc).not.toHaveBeenCalled();
    for (const [message, status] of [["AI_OFF", 409], ["PERMISSION_DENIED", 403], ["NOT_FOUND", 404], ["READING", 409]] as const) {
      const d = deps({ callerRpc: () => Promise.resolve({ data: null, error: { message } }) });
      expect(await handlePageRead({ organizationId: ORG, pageId: PAGE }, d)).toEqual({ status, body: { error: message } });
      expect(d.download).not.toHaveBeenCalled();
    }
  });

  it("marks the page failed with a code when the photo or the reader fails", async () => {
    const failing: PageReader = { name: "anthropic", model: "m", read: () => Promise.resolve({ ok: false, errorCode: "AI_BUSY" }) };
    const d = deps({}, failing);
    expect((await handlePageRead({ organizationId: ORG, pageId: PAGE }, d)).body).toMatchObject({ status: "failed", error_code: "AI_BUSY" });
    expect(d.adminRpc).toHaveBeenCalledWith("fail_page_extraction", { p_page_id: PAGE, p_claimed_at: claimed.claimed_at, p_code: "AI_BUSY" });
    const missing = deps({ download: () => Promise.resolve(null) });
    expect((await handlePageRead({ organizationId: ORG, pageId: PAGE }, missing)).body).toMatchObject({ error_code: "FILE_NOT_FOUND" });
  });

  it("encodes large photos without breaking", () => {
    const big = new Uint8Array(200_000).fill(65);
    expect(toBase64(big)).toBe(Buffer.from(big).toString("base64"));
  });
});
