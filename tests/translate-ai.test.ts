import { afterEach, describe, expect, test } from "bun:test";
import {
  aiEndpoint,
  parseAiTranslations,
  testAiConnection,
} from "../src/translate/ai.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("AI translation configuration", () => {
  test("builds the endpoint from a base URL", () => {
    expect(aiEndpoint("openai-chat", "https://api.deepseek.com")).toBe(
      "https://api.deepseek.com/v1/chat/completions",
    );
    expect(aiEndpoint("openai-chat", "https://api.deepseek.com/v1")).toBe(
      "https://api.deepseek.com/v1/chat/completions",
    );
    expect(aiEndpoint("openai-chat", "https://api.deepseek.com/v1/chat/completions")).toBe(
      "https://api.deepseek.com/v1/chat/completions",
    );
    expect(aiEndpoint("openai-responses", "https://api.openai.com/v1")).toBe(
      "https://api.openai.com/v1/responses",
    );
    expect(aiEndpoint("anthropic", "https://api.anthropic.com")).toBe(
      "https://api.anthropic.com/v1/messages",
    );
  });

  test("does not accept an endpoint from another protocol", () => {
    expect(() =>
      aiEndpoint("openai-responses", "https://api.deepseek.com/v1/chat/completions"),
    ).toThrow();
  });
});

describe("AI response parsing", () => {
  test("accepts plain and fenced JSON", () => {
    const sources = ["Hello <b i=0>world</b>."];
    expect(
      parseAiTranslations('{"translations":["你好<b i=0>世界</b>。"]}', sources),
    ).toEqual(["你好<b i=0>世界</b>。"]);
    expect(
      parseAiTranslations('```json\n{"translations":["你好<b i=0>世界</b>。"]}\n```', sources),
    ).toEqual(["你好<b i=0>世界</b>。"]);
  });

  test("rejects a response that changes placeholder tags", () => {
    expect(() =>
      parseAiTranslations('{"translations":["你好世界。"]}', ["Hello <b i=0>world</b>."]),
    ).toThrow();
    expect(() =>
      parseAiTranslations('{"translations":["你好<b i=1>世界</b>。"]}', ["Hello <b i=0>world</b>."]),
    ).toThrow();
  });

  test("rejects an unsafe tag", () => {
    expect(() =>
      parseAiTranslations(
        '{"translations":["你好<b i=0>世界</b><script>alert(1)</script>"]}',
        ["Hello <b i=0>world</b>."],
      ),
    ).toThrow();
  });
});

describe("AI connection test", () => {
  test("parses an OpenAI-compatible response", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '{"translations":["<b i=0>世界</b>，你好。"]}',
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    const sample = await testAiConnection(
      {
        protocol: "openai-chat",
        baseUrl: "https://api.deepseek.com",
        model: "deepseek-flash",
      },
      "test-key",
    );
    expect(sample).toContain("<b i=0>");
    expect(sample).toContain("世界");
  });
});
