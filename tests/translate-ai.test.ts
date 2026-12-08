import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  aiEndpoint,
  parseAiTranslations,
  resetAiProbe,
  testAiConnection,
  translateWithAi,
} from "../src/translate/ai.ts";
import type { AiProtocol } from "../shared/translate.ts";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  resetAiProbe();
});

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

const CONFIG = {
  baseUrl: "https://api.example.com",
  model: "test-model",
} as const;

interface RecordedCall {
  body: Record<string, unknown>;
  segments: string[];
  signal: AbortSignal | null;
}

function reply(protocol: AiProtocol, content: string, status = 200): Response {
  const payload =
    protocol === "anthropic"
      ? { content: [{ type: "text", text: content }] }
      : protocol === "openai-responses"
        ? { output_text: content }
        : { choices: [{ message: { content } }] };
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const echo =
  (protocol: AiProtocol) =>
  (segments: string[]): Response =>
    reply(protocol, JSON.stringify({ translations: segments.map((s) => `译:${s}`) }));

/** Replaces fetch with a recorder; `respond` receives the batch's segments. */
function recordFetch(
  protocol: AiProtocol,
  respond: (segments: string[], call: number) => Response | Promise<Response>,
): RecordedCall[] {
  const calls: RecordedCall[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const user =
      protocol === "anthropic"
        ? (body.messages as Array<{ content: string }>)[0]?.content
        : protocol === "openai-responses"
          ? body.input
          : (body.messages as Array<{ content: string }>)[1]?.content;
    const segments = (JSON.parse(String(user)) as { segments: string[] }).segments;
    calls.push({ body, segments, signal: init?.signal ?? null });
    return respond(segments, calls.length - 1);
  }) as unknown as typeof fetch;
  return calls;
}

/** Counts how many requests overlap while each one waits for `delay`. */
function trackOverlap(delay = 20): { peak: () => number; wait: () => Promise<void> } {
  let inFlight = 0;
  let peak = 0;
  return {
    peak: () => peak,
    wait: async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      try {
        await Bun.sleep(delay);
      } finally {
        inFlight -= 1;
      }
    },
  };
}

describe("thinking mode", () => {
  const cases: Array<[AiProtocol, Record<string, unknown>]> = [
    ["openai-chat", { thinking: { type: "disabled" } }],
    ["anthropic", { thinking: { type: "disabled" } }],
    ["openai-responses", { reasoning: { effort: "none" } }],
  ];

  for (const [protocol, field] of cases) {
    test(`turns thinking off for ${protocol}`, async () => {
      const calls = recordFetch(protocol, echo(protocol));
      const result = await translateWithAi(
        { ...CONFIG, protocol },
        "k",
        ["Hello"],
        "zh-Hans",
        "text",
      );
      expect(result).toEqual(["译:Hello"]);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.body).toMatchObject(field);
    });
  }

  test("retries without the switch when the endpoint rejects it, then remembers", async () => {
    const calls = recordFetch("openai-chat", (segments, call) =>
      call === 0
        ? new Response(JSON.stringify({ error: { message: "unknown field thinking" } }), {
            status: 400,
            headers: { "content-type": "application/json" },
          })
        : echo("openai-chat")(segments),
    );
    const config = { ...CONFIG, protocol: "openai-chat" as const };

    expect(await translateWithAi(config, "k", ["Hello"], "zh-Hans", "text")).toEqual([
      "译:Hello",
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.body.thinking).toEqual({ type: "disabled" });
    expect(calls[1]?.body.thinking).toBeUndefined();

    await translateWithAi(config, "k", ["Hello"], "zh-Hans", "text");
    expect(calls).toHaveLength(3);
    expect(calls[2]?.body.thinking).toBeUndefined();
  });

  test("does not retry when the endpoint fails for another reason", async () => {
    const calls = recordFetch(
      "openai-chat",
      () =>
        new Response(JSON.stringify({ error: { message: "quota" } }), {
          status: 402,
          headers: { "content-type": "application/json" },
        }),
    );

    await expect(
      translateWithAi({ ...CONFIG, protocol: "openai-chat" }, "k", ["Hello"], "zh-Hans", "text"),
    ).rejects.toMatchObject({
      code: "ai.http_error",
      params: { status: 402, detail: "quota" },
      upstreamStatus: 402,
    });
    expect(calls).toHaveLength(1);
  });
});

describe("batch scheduling", () => {
  test("still sends at most eight segments per batch", async () => {
    const calls = recordFetch("openai-chat", echo("openai-chat"));
    const segments = Array.from({ length: 9 }, (_, index) => `Segment ${index}`);

    const result = await translateWithAi(
      { ...CONFIG, protocol: "openai-chat" },
      "k",
      segments,
      "zh-Hans",
      "text",
    );

    expect(calls.map((call) => call.segments.length)).toEqual([8, 1]);
    expect(result).toEqual(segments.map((segment) => `译:${segment}`));
  });

  test("runs batches side by side up to the limit", async () => {
    const overlap = trackOverlap();
    const calls = recordFetch("openai-chat", async (segments) => {
      await overlap.wait();
      return echo("openai-chat")(segments);
    });
    // 1000 characters each, so four segments fill the 4000-character batch.
    const segments = Array.from({ length: 20 }, (_, index) => `${index}`.padEnd(1000, "x"));

    const result = await translateWithAi(
      { ...CONFIG, protocol: "openai-chat" },
      "k",
      segments,
      "zh-Hans",
      "text",
    );

    expect(calls).toHaveLength(5);
    expect(overlap.peak()).toBe(4);
    expect(result).toEqual(segments.map((segment) => `译:${segment}`));
  });

  test("shares the limit between concurrent requests", async () => {
    const overlap = trackOverlap();
    recordFetch("openai-chat", async (segments) => {
      await overlap.wait();
      return echo("openai-chat")(segments);
    });
    const config = { ...CONFIG, protocol: "openai-chat" as const };
    const segments = Array.from({ length: 12 }, (_, index) => `${index}`.padEnd(1000, "x"));

    const [first, second] = await Promise.all([
      translateWithAi(config, "k", segments, "zh-Hans", "text"),
      translateWithAi(config, "k", segments, "en", "text"),
    ]);

    expect(overlap.peak()).toBe(4);
    expect(first).toEqual(segments.map((segment) => `译:${segment}`));
    expect(second).toEqual(segments.map((segment) => `译:${segment}`));
  });

  test("a failed batch rejects the request and cancels the rest", async () => {
    const calls = recordFetch("openai-chat", async (segments) => {
      if (segments.some((segment) => segment.startsWith("bad"))) {
        return new Response(JSON.stringify({ error: { message: "boom" } }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      await Bun.sleep(50);
      return echo("openai-chat")(segments);
    });

    // The first segment fills a batch on its own, so the two run side by side.
    await expect(
      translateWithAi(
        { ...CONFIG, protocol: "openai-chat" },
        "k",
        [`bad ${"x".repeat(4000)}`, "good one"],
        "zh-Hans",
        "text",
      ),
    ).rejects.toMatchObject({ code: "ai.http_error", upstreamStatus: 500 });

    const good = calls.find((call) => call.segments[0]?.startsWith("good"));
    expect(good?.signal?.aborted).toBe(true);
  });
});
