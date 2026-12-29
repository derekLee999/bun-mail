import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  aiEndpoint,
  clearAi,
  disableAi,
  explainSelectionWithAi,
  exportAiBackup,
  getAiStatus,
  getVerifiedAi,
  importAiBackup,
  legacyAiProvider,
  listAiModels,
  markAiUnverified,
  modelsEndpoint,
  parseAiStore,
  parseAiTranslations,
  parseOtpReply,
  resetAiProbe,
  setAiStorage,
  testAiConnection,
  testAndSaveAi,
  translateWithAi,
  type AiStorage,
} from "../src/translate/ai.ts";
import {
  AI_PROVIDERS,
  aiProviderPreset,
  aiThinkingLevels,
  type AiProtocol,
  type AiProviderId,
  type AiThinking,
  type AiTranslationConfig,
} from "../shared/translate.ts";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  resetAiProbe();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  setAiStorage(null);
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

describe("AI provider presets", () => {
  test("offers two presets and one free-form slot", () => {
    expect(AI_PROVIDERS.map((preset) => preset.id)).toEqual([
      "deepseek",
      "minimax",
      "custom",
    ]);
    expect(aiProviderPreset("custom").protocol).toBeNull();
    expect(aiProviderPreset("custom").baseUrl).toBe("");
  });

  test("DeepSeek keeps the configuration the app shipped with", () => {
    expect(aiProviderPreset("deepseek")).toMatchObject({
      protocol: "openai-chat",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash",
      thinking: "off",
    });
  });

  test("MiniMax uses its Anthropic-compatible endpoint and the lowest thinking depth", () => {
    const preset = aiProviderPreset("minimax");
    expect(preset).toMatchObject({
      protocol: "anthropic",
      model: "MiniMax-M3.1-Flash",
      thinking: "low",
    });
    expect(aiEndpoint("anthropic", preset.baseUrl)).toBe(
      "https://api.minimax.cn/anthropic/v1/messages",
    );
  });

  test("MiniMax cannot be asked to turn thinking off", () => {
    expect(aiThinkingLevels("minimax")).toEqual(["low"]);
    expect(aiThinkingLevels("deepseek")).toEqual(["off", "low"]);
    expect(aiThinkingLevels("custom")).toEqual(["off", "low"]);
  });
});

describe("AI provider store", () => {
  const deepseek = {
    protocol: "openai-chat",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-flash",
    thinking: "off",
    verified: true,
  } as const;
  const minimax = {
    protocol: "anthropic",
    baseUrl: "https://api.minimax.cn/anthropic",
    model: "MiniMax-M3.1-Flash",
    thinking: "low",
    verified: false,
  } as const;

  test("keeps every configured slot and the one in use", () => {
    const store = parseAiStore(
      JSON.stringify({ active: "deepseek", providers: { deepseek, minimax } }),
    );
    expect(store.active).toBe("deepseek");
    expect(store.providers.deepseek).toEqual(deepseek);
    expect(store.providers.minimax).toEqual(minimax);
    expect(store.providers.custom).toBeUndefined();
  });

  test("reads anything unreadable as nothing configured", () => {
    const empty = { active: null, providers: {} };
    expect(parseAiStore(null)).toEqual(empty);
    expect(parseAiStore("not json")).toEqual(empty);
    expect(parseAiStore(JSON.stringify({ providers: [] }))).toEqual(empty);
    expect(
      parseAiStore(
        JSON.stringify({
          active: "deepseek",
          providers: { deepseek: { ...deepseek, thinking: "medium" } },
        }),
      ),
    ).toEqual(empty);
  });

  test("drops an active slot that has no configuration", () => {
    expect(
      parseAiStore(JSON.stringify({ active: "deepseek", providers: { minimax } })).active,
    ).toBeNull();
  });

  test("puts a configuration from before providers existed into the slot it equals", () => {
    expect(
      legacyAiProvider({
        protocol: "openai-chat",
        baseUrl: "https://api.deepseek.com",
        model: "deepseek-flash",
      }),
    ).toBe("deepseek");
    expect(
      legacyAiProvider({
        protocol: "anthropic",
        baseUrl: "https://api.minimax.cn/anthropic",
        model: "MiniMax-M3.1-Flash",
      }),
    ).toBe("minimax");
    expect(
      legacyAiProvider({
        protocol: "openai-chat",
        baseUrl: "https://proxy.example.com",
        model: "gpt-4o-mini",
      }),
    ).toBe("custom");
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
        thinking: "off",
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
  thinking: "off",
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

  const lowCases: Array<[AiProtocol, Record<string, unknown>]> = [
    ["anthropic", { output_config: { effort: "low" } }],
    ["openai-chat", { reasoning_effort: "low" }],
    ["openai-responses", { reasoning: { effort: "low" } }],
  ];

  for (const [protocol, field] of lowCases) {
    test(`asks for the lowest depth on ${protocol}`, async () => {
      const calls = recordFetch(protocol, echo(protocol));
      const result = await translateWithAi(
        { ...CONFIG, protocol, thinking: "low" as AiThinking },
        "k",
        ["Hello"],
        "zh-Hans",
        "text",
      );
      expect(result).toEqual(["译:Hello"]);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.body).toMatchObject(field);
      // The switch that would answer 400 must not ride along.
      expect(calls[0]?.body.thinking).toBeUndefined();
      expect(calls[0]?.body.reasoning).not.toEqual({ effort: "none" });
    });
  }

  test("remembers a rejected depth per mode", async () => {
    const calls = recordFetch("anthropic", (segments, call) =>
      call === 0
        ? new Response(JSON.stringify({ error: { message: "unknown field output_config" } }), {
            status: 400,
            headers: { "content-type": "application/json" },
          })
        : echo("anthropic")(segments),
    );
    const low = { ...CONFIG, protocol: "anthropic" as const, thinking: "low" as const };

    expect(await translateWithAi(low, "k", ["Hello"], "zh-Hans", "text")).toEqual([
      "译:Hello",
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.body.output_config).toEqual({ effort: "low" });
    expect(calls[1]?.body.output_config).toBeUndefined();

    // Another mode on the same endpoint is probed again.
    await translateWithAi({ ...low, thinking: "off" }, "k", ["Hello"], "zh-Hans", "text");
    expect(calls).toHaveLength(3);
    expect(calls[2]?.body.thinking).toEqual({ type: "disabled" });
  });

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

// ---------------------------------------------------------- stored providers

const STORE_KEY = "translate.ai.providers";
const LEGACY_KEY = "translate.ai.config";

/** An in-memory kv table and Keychain; a missing key throws, as the real one does. */
function fakeStorage(
  records: Record<string, string> = {},
  keys: Record<string, string> = {},
) {
  const kv = { ...records };
  const keychain = { ...keys };
  const storage: AiStorage = {
    read: (key) => kv[key] ?? null,
    write: (key, value) => {
      kv[key] = value;
    },
    remove: (key) => {
      delete kv[key];
    },
    getKey: async (account) => {
      if (!(account in keychain)) throw new Error(`no key for ${account}`);
      return keychain[account]!;
    },
    saveKey: async (account, key) => {
      keychain[account] = key;
    },
    deleteKey: async (account) => {
      delete keychain[account];
    },
  };
  return { kv, keychain, storage };
}

function provider(status: AiTranslationConfig, id: AiProviderId) {
  const found = status.providers.find((item) => item.id === id);
  if (!found) throw new Error(`no provider ${id}`);
  return found;
}

const DEEPSEEK_INPUT = {
  provider: "deepseek",
  protocol: "openai-chat",
  baseUrl: "https://api.deepseek.com",
  model: "deepseek-flash",
  thinking: "off",
  apiKey: "sk-deepseek",
} as const;

const MINIMAX_INPUT = {
  provider: "minimax",
  protocol: "anthropic",
  baseUrl: "https://api.minimax.cn/anthropic",
  model: "MiniMax-M3.1-Flash",
  thinking: "low",
  apiKey: "sk-minimax",
} as const;

async function configureBoth(): Promise<ReturnType<typeof fakeStorage>> {
  const fake = fakeStorage();
  setAiStorage(fake.storage);
  recordFetch("openai-chat", echo("openai-chat"));
  await testAndSaveAi(DEEPSEEK_INPUT);
  recordFetch("anthropic", echo("anthropic"));
  await testAndSaveAi(MINIMAX_INPUT);
  return fake;
}

describe("provider configuration", () => {
  const legacy = {
    protocol: "openai-chat",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-flash",
    verified: true,
  };

  test("moves the single configuration of earlier versions into the DeepSeek slot", async () => {
    const fake = fakeStorage(
      { [LEGACY_KEY]: JSON.stringify(legacy) },
      { "translate:ai": "sk-legacy" },
    );
    setAiStorage(fake.storage);

    const status = await getAiStatus();
    expect(status.active).toBe("deepseek");
    expect(provider(status, "deepseek")).toMatchObject({
      configured: true,
      verified: true,
      hasKey: true,
      keyHint: "sk-…gacy",
      thinking: "off",
    });
    // The other slots are untouched and show their presets.
    expect(provider(status, "minimax")).toMatchObject({
      configured: false,
      verified: false,
      hasKey: false,
      model: "MiniMax-M3.1-Flash",
      thinking: "low",
    });
    expect(fake.kv[LEGACY_KEY]).toBeUndefined();
    expect(fake.keychain).toEqual({ "translate:ai:deepseek": "sk-legacy" });
    expect(await getVerifiedAi()).toMatchObject({
      provider: "deepseek",
      apiKey: "sk-legacy",
    });
  });

  test("puts a configuration that is no preset into the free-form slot", async () => {
    const other = { ...legacy, baseUrl: "https://proxy.example.com", model: "gpt-4o-mini" };
    const fake = fakeStorage(
      { [LEGACY_KEY]: JSON.stringify(other) },
      { "translate:ai": "sk-legacy" },
    );
    setAiStorage(fake.storage);

    const status = await getAiStatus();
    expect(status.active).toBe("custom");
    expect(provider(status, "custom")).toMatchObject({
      baseUrl: "https://proxy.example.com",
      model: "gpt-4o-mini",
      verified: true,
    });
    expect(provider(status, "deepseek").configured).toBe(false);
    expect(fake.keychain).toEqual({ "translate:ai:custom": "sk-legacy" });
  });

  test("keeps the old records when the Keychain refuses the write, and retries later", async () => {
    const fake = fakeStorage(
      { [LEGACY_KEY]: JSON.stringify(legacy) },
      { "translate:ai": "sk-legacy" },
    );
    let locked = true;
    setAiStorage({
      ...fake.storage,
      saveKey: async (account, key) => {
        if (locked) throw new Error("keychain locked");
        await fake.storage.saveKey(account, key);
      },
    });

    const first = await getAiStatus();
    expect(first.active).toBeNull();
    expect(provider(first, "deepseek").hasKey).toBe(false);
    expect(fake.kv[LEGACY_KEY]).toBeDefined();
    expect(fake.keychain).toEqual({ "translate:ai": "sk-legacy" });

    locked = false;
    const second = await getAiStatus();
    expect(second.active).toBe("deepseek");
    expect(fake.kv[LEGACY_KEY]).toBeUndefined();
    expect(fake.keychain).toEqual({ "translate:ai:deepseek": "sk-legacy" });
  });

  test("keeps each provider's key and configuration when another one is tested", async () => {
    const fake = await configureBoth();
    const status = await getAiStatus();

    expect(status.active).toBe("minimax");
    expect(provider(status, "deepseek")).toMatchObject({
      configured: true,
      verified: true,
      hasKey: true,
      model: "deepseek-flash",
    });
    expect(provider(status, "minimax")).toMatchObject({
      verified: true,
      keyHint: "sk-…imax",
      thinking: "low",
    });
    expect(fake.keychain).toEqual({
      "translate:ai:deepseek": "sk-deepseek",
      "translate:ai:minimax": "sk-minimax",
    });
    expect(parseAiStore(fake.kv[STORE_KEY] ?? null).providers.minimax).toMatchObject({
      protocol: "anthropic",
      baseUrl: "https://api.minimax.cn/anthropic",
      model: "MiniMax-M3.1-Flash",
      thinking: "low",
    });
  });

  test("testing a verified provider again makes it the one in use", async () => {
    const fake = await configureBoth();
    recordFetch("openai-chat", echo("openai-chat"));

    const status = (await testAndSaveAi({ ...DEEPSEEK_INPUT, apiKey: undefined })).status;
    expect(status.active).toBe("deepseek");
    expect(provider(status, "minimax").verified).toBe(true);
    expect(await getVerifiedAi()).toMatchObject({
      provider: "deepseek",
      apiKey: "sk-deepseek",
    });
    // The other provider's key is untouched.
    expect(fake.keychain).toEqual({
      "translate:ai:deepseek": "sk-deepseek",
      "translate:ai:minimax": "sk-minimax",
    });
  });

  test("disable keeps the key, clear removes only that provider", async () => {
    const fake = await configureBoth();

    const disabled = await disableAi("minimax");
    expect(disabled.active).toBeNull();
    expect(provider(disabled, "minimax")).toMatchObject({
      configured: true,
      verified: false,
      hasKey: true,
    });
    expect(await getVerifiedAi()).toBeNull();

    const cleared = await clearAi("minimax");
    expect(provider(cleared, "minimax")).toMatchObject({
      configured: false,
      verified: false,
      hasKey: false,
      model: "MiniMax-M3.1-Flash",
    });
    expect(provider(cleared, "deepseek")).toMatchObject({ verified: true, hasKey: true });
    expect(fake.keychain).toEqual({ "translate:ai:deepseek": "sk-deepseek" });
  });

  test("a provider that answered as if its key were gone stops being the one in use", async () => {
    const fake = fakeStorage();
    setAiStorage(fake.storage);
    recordFetch("openai-chat", echo("openai-chat"));
    await testAndSaveAi(DEEPSEEK_INPUT);

    await markAiUnverified();
    const status = await getAiStatus();
    expect(status.active).toBeNull();
    expect(provider(status, "deepseek")).toMatchObject({ verified: false, hasKey: true });
    expect(await getVerifiedAi()).toBeNull();
    expect(fake.keychain["translate:ai:deepseek"]).toBe("sk-deepseek");
  });
});

// ------------------------------------------------------------ backup / restore

describe("backup and restore", () => {
  const deepseekBackup = {
    id: "deepseek",
    protocol: "openai-chat",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-flash",
    thinking: "off",
    verified: true,
    apiKey: "sk-deepseek",
  } as const;

  test("exports every configured provider with its key", async () => {
    await configureBoth();
    const backup = await exportAiBackup();

    expect(backup.translate).toEqual({
      active: "minimax",
      providers: [
        deepseekBackup,
        {
          id: "minimax",
          protocol: "anthropic",
          baseUrl: "https://api.minimax.cn/anthropic",
          model: "MiniMax-M3.1-Flash",
          thinking: "low",
          verified: true,
          apiKey: "sk-minimax",
        },
      ],
    });
    expect(backup.warnings).toEqual([]);
  });

  test("exports nothing when no provider is configured", async () => {
    setAiStorage(fakeStorage().storage);
    expect(await exportAiBackup()).toEqual({ translate: null, warnings: [] });
  });

  test("warns about a provider whose key is missing from the Keychain", async () => {
    const fake = fakeStorage({
      [STORE_KEY]: JSON.stringify({
        active: "deepseek",
        providers: {
          deepseek: {
            protocol: "openai-chat",
            baseUrl: "https://api.deepseek.com",
            model: "deepseek-flash",
            thinking: "off",
            verified: true,
          },
        },
      }),
    });
    setAiStorage(fake.storage);

    const backup = await exportAiBackup();
    expect(backup.translate?.providers).toEqual([{ ...deepseekBackup, apiKey: undefined }]);
    expect(backup.warnings).toEqual([
      {
        code: "bmail.export_translate_key_missing",
        params: { provider: "@translate.providers.deepseek" },
      },
    ]);
  });

  test("restores the providers, keys and the one in use on another Mac", async () => {
    const source = await configureBoth();
    const backup = await exportAiBackup();
    const target = fakeStorage();
    setAiStorage(target.storage);

    const result = await importAiBackup(backup.translate);
    expect(result).toEqual({ restored: ["deepseek", "minimax"], active: "minimax", warnings: [] });
    expect(target.keychain).toEqual(source.keychain);
    expect(parseAiStore(target.kv[STORE_KEY] ?? null)).toEqual(
      parseAiStore(source.kv[STORE_KEY] ?? null),
    );
    // Ready to translate without another test.
    expect(await getVerifiedAi()).toMatchObject({ provider: "minimax", apiKey: "sk-minimax" });
  });

  test("keeps the providers and the key this Mac already has", async () => {
    const fake = fakeStorage(
      {
        [STORE_KEY]: JSON.stringify({
          active: "custom",
          providers: {
            custom: {
              protocol: "openai-chat",
              baseUrl: "https://proxy.example.com",
              model: "gpt-4o-mini",
              thinking: "off",
              verified: true,
            },
          },
        }),
      },
      { "translate:ai:custom": "sk-local" },
    );
    setAiStorage(fake.storage);

    // The backup's provider came without a key, so it cannot take over.
    const result = await importAiBackup({
      active: "deepseek",
      providers: [{ ...deepseekBackup, apiKey: undefined }],
    });
    expect(result).toEqual({ restored: ["deepseek"], active: "custom", warnings: [] });

    const status = await getAiStatus();
    expect(provider(status, "deepseek")).toMatchObject({
      configured: true,
      verified: false,
      hasKey: false,
    });
    expect(provider(status, "custom")).toMatchObject({ verified: true, hasKey: true });
    expect(fake.keychain).toEqual({ "translate:ai:custom": "sk-local" });
  });

  test("skips unreadable entries and normalizes the rest", async () => {
    const fake = fakeStorage();
    setAiStorage(fake.storage);

    const result = await importAiBackup({
      active: "minimax",
      providers: [
        { ...deepseekBackup, id: "nope" },
        { ...deepseekBackup, protocol: "anthropic", baseUrl: "ftp://api.example.com" },
        {
          ...deepseekBackup,
          baseUrl: "https://api.deepseek.com/",
          model: " deepseek-flash ",
          apiKey: " sk-deepseek ",
        },
      ],
    });
    expect(result.restored).toEqual(["deepseek"]);
    // The provider the backup used was not restored, so nothing is switched on.
    expect(result.active).toBeNull();
    expect(result.warnings).toEqual([
      { code: "bmail.translate_provider_invalid", params: { position: 1 } },
      { code: "bmail.translate_provider_invalid", params: { position: 2 } },
    ]);
    expect(fake.keychain).toEqual({ "translate:ai:deepseek": "sk-deepseek" });
    expect(parseAiStore(fake.kv[STORE_KEY] ?? null).providers.deepseek).toEqual({
      protocol: "openai-chat",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash",
      thinking: "off",
      verified: true,
    });
  });

  test("keeps the slot when the Keychain refuses the key", async () => {
    const fake = fakeStorage();
    setAiStorage({
      ...fake.storage,
      saveKey: async () => {
        throw new Error("keychain locked");
      },
    });

    const result = await importAiBackup({ active: "deepseek", providers: [deepseekBackup] });
    expect(result).toEqual({
      restored: [],
      active: null,
      warnings: [
        {
          code: "bmail.import_translate_key_failed",
          params: { provider: "@translate.providers.deepseek" },
        },
      ],
    });
    expect(fake.kv[STORE_KEY]).toBeUndefined();
    expect(provider(await getAiStatus(), "deepseek").configured).toBe(false);
  });

  test("rejects a section that is not a provider list", async () => {
    const expected = {
      restored: [],
      active: null,
      warnings: [{ code: "bmail.import_translate_invalid" }],
    };
    setAiStorage(fakeStorage().storage);
    expect(await importAiBackup("nope")).toEqual(expected);
    expect(await importAiBackup({ providers: {} })).toEqual(expected);
  });
});

// ------------------------------------------------------------- model listing

describe("model listing", () => {
  test("lists models beside the endpoint that answers messages", () => {
    expect(modelsEndpoint("openai-chat", "https://api.deepseek.com")).toBe(
      "https://api.deepseek.com/models",
    );
    expect(modelsEndpoint("openai-chat", "https://api.openai.com/v1")).toBe(
      "https://api.openai.com/v1/models",
    );
    expect(modelsEndpoint("openai-chat", "https://api.deepseek.com/v1/chat/completions")).toBe(
      "https://api.deepseek.com/v1/models",
    );
    expect(modelsEndpoint("anthropic", "https://api.minimax.cn/anthropic")).toBe(
      "https://api.minimax.cn/anthropic/v1/models?limit=1000",
    );
    // The Anthropic root comes with and without `/v1`; never two of them.
    expect(modelsEndpoint("anthropic", "https://api.anthropic.com/v1")).toBe(
      "https://api.anthropic.com/v1/models?limit=1000",
    );
    expect(modelsEndpoint("anthropic", "https://api.anthropic.com/v1/messages")).toBe(
      "https://api.anthropic.com/v1/models?limit=1000",
    );
  });

  /** Replaces fetch with a recorder that answers `body` with `status`. */
  function recordListing(status: number, body: unknown) {
    const calls: Array<{ url: string; headers: Headers }> = [];
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), headers: new Headers(init?.headers) });
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    return calls;
  }

  test("reads the stored key and sorts the IDs the endpoint lists", async () => {
    const fake = fakeStorage({}, { "translate:ai:deepseek": "sk-stored" });
    setAiStorage(fake.storage);
    const calls = recordListing(200, {
      data: [
        { id: "deepseek-chat" },
        { id: "deepseek-flash" },
        { id: "deepseek-chat" },
        { name: "deepseek-reasoner" },
        { id: "  " },
      ],
    });

    const models = await listAiModels({
      provider: "deepseek",
      protocol: "openai-chat",
      baseUrl: "https://api.deepseek.com",
    });
    expect(models).toEqual(["deepseek-chat", "deepseek-flash", "deepseek-reasoner"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.deepseek.com/models");
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer sk-stored");
  });

  test("sends the typed key as the Anthropic header and accepts a models list", async () => {
    setAiStorage(fakeStorage().storage);
    const calls = recordListing(200, { models: [{ id: "MiniMax-M3.1-Flash" }] });

    const models = await listAiModels({
      provider: "minimax",
      protocol: "anthropic",
      baseUrl: "https://api.minimax.cn/anthropic",
      apiKey: "sk-typed",
    });
    expect(models).toEqual(["MiniMax-M3.1-Flash"]);
    expect(calls[0]?.headers.get("x-api-key")).toBe("sk-typed");
    expect(calls[0]?.headers.get("anthropic-version")).toBe("2023-06-01");
  });

  test("needs a key, and reports what the endpoint answered", async () => {
    setAiStorage(fakeStorage().storage);
    await expect(
      listAiModels({
        provider: "custom",
        protocol: "openai-chat",
        baseUrl: "https://api.example.com",
      }),
    ).rejects.toMatchObject({ code: "ai.api_key_required" });

    recordListing(401, { error: { message: "Authentication Fails" } });
    await expect(
      listAiModels({
        provider: "custom",
        protocol: "openai-chat",
        baseUrl: "https://api.example.com",
        apiKey: "sk-wrong",
      }),
    ).rejects.toMatchObject({
      code: "ai.http_error",
      params: { status: 401, detail: "Authentication Fails" },
      upstreamStatus: 401,
    });
  });
});

describe("code extraction replies", () => {
  test("reads the code out of a clean JSON answer", () => {
    expect(parseOtpReply('{"code":"482913"}')).toBe("482913");
    expect(parseOtpReply('```json\n{"code": " KKAGLQ "}\n```')).toBe("KKAGLQ");
  });

  test("keeps a grouped or prefixed code as one token", () => {
    expect(parseOtpReply('{"code":"123 456"}')).toBe("123456");
    expect(parseOtpReply('{"code":"G-739104"}')).toBe("G-739104");
  });

  test("answers that carry no usable code count as nothing", () => {
    expect(parseOtpReply('{"code":null}')).toBeNull();
    expect(parseOtpReply('{"code":""}')).toBeNull();
    expect(parseOtpReply('{"code":"please check the email"}')).toBeNull();
    expect(parseOtpReply('{"code":"1234567890123"}')).toBeNull();
    expect(parseOtpReply('{"code":"abc"}')).toBeNull();
    expect(parseOtpReply("no json here")).toBeNull();
  });
});

describe("selected-text explanation", () => {
  const store = {
    active: "deepseek",
    providers: {
      deepseek: {
        protocol: "openai-chat",
        baseUrl: "https://api.deepseek.com",
        model: "deepseek-flash",
        thinking: "off",
        verified: true,
      },
    },
  };

  function verifiedExplain(): ReturnType<typeof fakeStorage> {
    const fake = fakeStorage(
      { [STORE_KEY]: JSON.stringify(store) },
      { "translate:ai:deepseek": "sk-explain" },
    );
    setAiStorage(fake.storage);
    return fake;
  }

  function explanationReply(content = '{"meaning":"一段解释。","notes":[]}'): Response {
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  test("rejects an empty or oversized selection before calling the provider", async () => {
    verifiedExplain();
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return explanationReply();
    }) as unknown as typeof fetch;

    await expect(
      explainSelectionWithAi({ text: "   ", target: "zh-Hans" }),
    ).rejects.toMatchObject({ code: "ai.selection_required" });
    await expect(
      explainSelectionWithAi({ text: "x".repeat(3001), target: "zh-Hans" }),
    ).rejects.toMatchObject({ code: "ai.selection_too_long" });
    expect(called).toBe(false);
  });

  test("says no model is connected when none is verified", async () => {
    setAiStorage(fakeStorage().storage);
    await expect(
      explainSelectionWithAi({ text: "reconcile", target: "zh-Hans" }),
    ).rejects.toMatchObject({ code: "ai.not_configured" });
  });

  test("sends the selection with its context and returns the explanation", async () => {
    verifiedExplain();
    let messages: Array<{ role: string; content: string }> = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      messages = body.messages;
      return explanationReply(
        JSON.stringify({
          term: "reconcile",
          translation: "核对",
          meaning: "在这封邮件里指把两边的账目对上。",
          notes: ["常用于财务。"],
        }),
      );
    }) as unknown as typeof fetch;

    const explanation = await explainSelectionWithAi({
      text: "  reconcile  ",
      target: "zh-Hans",
      context: "Please reconcile the accounts before Friday.",
      subject: "Weekly report",
    });

    expect(explanation.term).toBe("reconcile");
    expect(explanation.translation).toBe("核对");
    expect(explanation.meaning).toContain("账目");
    expect(explanation.notes).toEqual(["常用于财务。"]);
    expect(JSON.parse(messages[1]!.content)).toEqual({
      subject: "Weekly report",
      context: "Please reconcile the accounts before Friday.",
      selection: "reconcile",
    });
  });

  test("a rejected key disables the provider and maps to ai.not_configured", async () => {
    const fake = verifiedExplain();
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: "invalid key" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;

    await expect(
      explainSelectionWithAi({ text: "reconcile", target: "zh-Hans" }),
    ).rejects.toMatchObject({ code: "ai.not_configured" });

    const status = await getAiStatus();
    expect(status.active).toBeNull();
    expect(provider(status, "deepseek")).toMatchObject({
      verified: false,
      hasKey: true,
    });
    expect(fake.keychain["translate:ai:deepseek"]).toBe("sk-explain");
  });

  test("uses the shared AI concurrency limit", async () => {
    verifiedExplain();
    let inFlight = 0;
    let peak = 0;
    globalThis.fetch = (async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      // Long enough that the first four calls all overlap even with the
      // storage lookups before fetch().
      await Bun.sleep(80);
      inFlight -= 1;
      return explanationReply();
    }) as unknown as typeof fetch;

    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        explainSelectionWithAi({ text: `word ${index}`, target: "zh-Hans" }),
      ),
    );

    expect(peak).toBe(4);
    expect(results).toHaveLength(6);
    expect(results.every((item) => item.meaning === "一段解释。")).toBe(true);
  });
});
