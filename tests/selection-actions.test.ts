import { describe, expect, test } from "bun:test";
import {
  emailLinkTarget,
  linkTargetForSelection,
  looksLikeIdentifier,
  selectedUrl,
  selectionSecondary,
} from "../web/src/lib/selection-text.ts";

describe("links in selected mail text", () => {
  test("recognizes a URL that was typed as text", () => {
    expect(selectedUrl("https://example.com/docs")).toBe("https://example.com/docs");
    expect(selectedUrl("www.example.com/path")).toBe("https://www.example.com/path");
    expect(selectedUrl("example.com/path?q=1")).toBe("https://example.com/path?q=1");
  });

  test("drops sentence punctuation from the end", () => {
    expect(selectedUrl("https://example.com/docs.")).toBe("https://example.com/docs");
    expect(selectedUrl("（https://example.com/docs）")).toBeNull();
  });

  test("ignores ordinary phrases and non-http schemes", () => {
    expect(selectedUrl("quarterly revenue")).toBeNull();
    expect(emailLinkTarget("mailto:someone@example.com")).toBeNull();
    expect(emailLinkTarget("#section")).toBeNull();
  });

  test("uses the anchor behind visible link text", () => {
    expect(linkTargetForSelection("https://example.com/changelog", "the changelog")).toBe(
      "https://example.com/changelog",
    );
    expect(linkTargetForSelection("//example.com/x", "link")).toBe("https://example.com/x");
    expect(linkTargetForSelection(null, "www.example.com")).toBe("https://www.example.com");
  });
});

describe("the pill's second action", () => {
  test("a link opens in the default browser", () => {
    expect(
      selectionSecondary({
        url: "https://example.com",
        text: "changelog",
        translatable: true,
        target: "zh-Hans",
      }),
    ).toBe("open");
  });

  test("original-language text translates when the mail offers it", () => {
    expect(
      selectionSecondary({
        url: null,
        text: "quarterly revenue",
        translatable: true,
        target: "zh-Hans",
      }),
    ).toBe("translate");
  });

  test("text already in the target language keeps only Copy and Explain", () => {
    expect(
      selectionSecondary({
        url: null,
        text: "本周的进度已经整理好了",
        translatable: true,
        target: "zh-Hans",
      }),
    ).toBeNull();
    expect(
      selectionSecondary({
        url: null,
        text: "Hello world",
        translatable: true,
        target: "en",
      }),
    ).toBeNull();
  });

  test("a mail with no translation offer never shows Translate", () => {
    expect(
      selectionSecondary({
        url: null,
        text: "Hello world",
        translatable: false,
        target: "zh-Hans",
      }),
    ).toBeNull();
  });

  test("codes, addresses and identifiers are copy material, not translation", () => {
    for (const text of [
      "KKAGLQ",
      "35VWX",
      "K K A G L Q",
      "hello@example.com",
      "file_name",
      "v2.1.0",
    ]) {
      expect(looksLikeIdentifier(text)).toBe(true);
      expect(
        selectionSecondary({
          url: null,
          text,
          translatable: true,
          target: "zh-Hans",
        }),
      ).toBeNull();
    }
    expect(looksLikeIdentifier("quarterly revenue")).toBe(false);
    expect(looksLikeIdentifier("Hello")).toBe(false);
    expect(looksLikeIdentifier("你好，世界")).toBe(false);
  });
});
