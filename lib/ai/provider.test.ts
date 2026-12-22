import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureProgressNoteTitle, suggestMappingWithAi } from "@/lib/ai/provider";

describe("ensureProgressNoteTitle", () => {
  it("prepends a dated title when missing", () => {
    expect(ensureProgressNoteTitle("Emma is doing well.", "July 13, 2026")).toBe(
      "# Progress Note — July 13, 2026\n\nEmma is doing well."
    );
  });

  it("rewrites an existing Progress Note heading to the dated form", () => {
    const md = "# Progress Note: Emma\n\n### Overview\n\nHello";
    expect(ensureProgressNoteTitle(md, "July 13, 2026")).toBe(
      "# Progress Note — July 13, 2026\n\n### Overview\n\nHello"
    );
  });
});

describe("suggestMappingWithAi", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function stubReply(status: number, body: unknown) {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(body), { status })
    );
    vi.stubGlobal("fetch", fetchMock);
    return () => JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
  }

  const suggest = (provider: "openai" | "anthropic") =>
    suggestMappingWithAi({
      provider,
      apiKey: "key",
      headers: ["Child"],
      sampleRows: [],
    });

  it("reads Anthropic's answer when thinking comes first", async () => {
    const sent = stubReply(200, {
      stop_reason: "end_turn",
      content: [
        { type: "thinking", thinking: "" },
        { type: "text", text: '{"student_name":"Child"}' },
      ],
    });
    const { mapping, error } = await suggest("anthropic");
    expect(error).toBeUndefined();
    expect(mapping.student_name).toBe("Child");
    expect(sent()).not.toHaveProperty("temperature");
  });

  it("reads OpenAI's answer and sends no sampling parameters", async () => {
    const sent = stubReply(200, {
      choices: [
        { finish_reason: "stop", message: { content: '{"student_name":"Child"}' } },
      ],
    });
    expect((await suggest("openai")).mapping.student_name).toBe("Child");
    expect(sent()).not.toHaveProperty("temperature");
  });

  it.each([
    ["openai", { choices: [{ finish_reason: "length", message: { content: "" } }] }],
    ["anthropic", { stop_reason: "max_tokens", content: [{ type: "thinking" }] }],
    ["anthropic", { stop_reason: "refusal", content: [] }],
  ] as const)("reports an unusable %s answer", async (provider, body) => {
    stubReply(200, body);
    expect((await suggest(provider)).error).toBeTruthy();
  });

  it("explains a retired model and how to replace it", async () => {
    vi.stubEnv("COGNOTE_ANTHROPIC_MODEL", "old-model");
    const sent = stubReply(404, { error: { type: "not_found_error" } });
    const { error } = await suggest("anthropic");
    expect(sent().model).toBe("old-model");
    expect(error).toContain("old-model");
    expect(error).toContain("COGNOTE_ANTHROPIC_MODEL");
  });

  it("points to the settings page when the key is rejected", async () => {
    stubReply(401, {});
    expect((await suggest("openai")).error).toContain("Optional AI");
  });
});
