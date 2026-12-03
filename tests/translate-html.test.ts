import { describe, expect, test } from "bun:test";
import { DOMParser } from "linkedom";
import {
  translateHtml,
  translatePlainText,
} from "../web/src/lib/translate/html.ts";

// The translator is injectable, so these tests need no network. linkedom
// provides the small DOM subset the paragraph walker uses.
(globalThis as unknown as { DOMParser: typeof DOMParser }).DOMParser = DOMParser;

const fakeTranslate = async (segments: readonly string[]): Promise<string[]> =>
  segments.map((segment) =>
    segment.replace(/(^|>)([^<]+)(?=<|$)/g, (_match, before: string, text: string) => `${before}译${text}`),
  );

describe("html paragraph translation", () => {
  test("keeps links, emphasis and images around translated text", async () => {
    const html =
      '<p>Hello <strong>world</strong> and <a href="https://example.com/x">link</a>.</p>' +
      '<p>Hello <img src="https://example.com/a.png" alt=""></p>';
    const result = await translateHtml(html, "zh-Hans", { translate: fakeTranslate });

    expect(result.failed).toBe(false);
    expect(result.translated).toBe(2);
    expect(result.html).toContain("译Hello");
    expect(result.html).toContain("<strong>");
    expect(result.html).toContain('href="https://example.com/x"');
    expect(result.html).toContain('src="https://example.com/a.png"');
    expect(result.html).not.toContain("bunmail-tr");
  });

  test("leaves text already in the target language alone", async () => {
    let calls = 0;
    const result = await translateHtml("<p>你好，本周的进度已经整理好了。</p>", "zh-Hans", {
      translate: async (segments) => {
        calls += 1;
        return [...segments];
      },
    });
    expect(calls).toBe(0);
    expect(result.translated).toBe(0);
    expect(result.html).toContain("你好，本周的进度已经整理好了。");
  });

  test("treats a double line break as a paragraph boundary", async () => {
    const segments: string[] = [];
    await translateHtml("<div>Hello<br><br>World</div>", "zh-Hans", {
      translate: async (items) => {
        segments.push(...items);
        return items.map((item) => `译${item}`);
      },
    });
    expect(segments).toHaveLength(2);
    expect(segments[0]).toContain("Hello");
    expect(segments[1]).toContain("World");
  });

  test("keeps the original when the provider fails", async () => {
    const result = await translateHtml("<p>Hello world</p>", "zh-Hans", {
      translate: async () => {
        throw new Error("offline");
      },
    });
    expect(result.failed).toBe(true);
    expect(result.translated).toBe(0);
    expect(result.html).toContain("Hello world");
    expect(result.html).not.toContain("bunmail-tr");
  });

  test("leaves hidden preheader text alone", async () => {
    const segments: string[] = [];
    await translateHtml(
      '<div style="display: none">A hidden preheader</div><p>Hello reader</p>',
      "zh-Hans",
      {
        translate: async (items) => {
          segments.push(...items);
          return items.map((item) => `译${item}`);
        },
      },
    );
    expect(segments).toHaveLength(1);
    expect(segments[0]).toContain("Hello reader");
    expect(segments.join("")).not.toContain("preheader");
  });

  test("does not translate a bare URL link", async () => {
    const result = await translateHtml(
      '<p>See <a href="https://example.com/x">https://example.com/x</a></p>',
      "zh-Hans",
      { translate: fakeTranslate },
    );
    expect(result.html).toContain('href="https://example.com/x"');
    expect(result.html).toContain("https://example.com/x");
  });

  test("translates plain text around blank lines", async () => {
    const result = await translatePlainText("Hello\n\nWorld", "zh-Hans", {
      translate: async (segments) => segments.map((segment) => `译:${segment}`),
    });
    expect(result.failed).toBe(false);
    expect(result.text).toBe("译:Hello\n\n译:World");
  });
});