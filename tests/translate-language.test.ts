import { describe, expect, test } from "bun:test";
import {
  defaultTranslateTarget,
  targetForLocale,
} from "../shared/translate.ts";
import {
  detectLanguage,
  needsTranslation,
  threadNeedsTranslation,
} from "../web/src/lib/translate/language.ts";
import type { ThreadDetail } from "../shared/types.ts";

describe("translation language detection", () => {
  test("detects the dominant script", () => {
    expect(detectLanguage("Hello world, this is English.")?.code).toBe("en");
    expect(detectLanguage("你好，这是一封中文邮件。")?.code).toBe("zh");
    expect(detectLanguage("こんにちは、今日はいい天気ですね。")?.code).toBe("ja");
    expect(detectLanguage("안녕하세요, 오늘 날씨가 좋네요.")?.code).toBe("ko");
  });

  test("offers translation only when the language differs", () => {
    expect(needsTranslation("Hello world", "zh-Hans", 4)).toBe(true);
    expect(needsTranslation("你好，本周的进度已经整理好了。", "zh-Hans", 4)).toBe(false);
    expect(needsTranslation("Hello world", "en", 4)).toBe(false);
    expect(needsTranslation("12345", "zh-Hans", 4)).toBe(false);
    expect(needsTranslation("", "zh-Hans", 4)).toBe(false);
  });

  test("distinguishes simplified and traditional Chinese", () => {
    expect(needsTranslation("這是一封繁體中文郵件，請查收。", "zh-Hans", 4)).toBe(true);
    expect(needsTranslation("这是一封简体中文邮件，请查收。", "zh-Hant", 4)).toBe(true);
    expect(needsTranslation("这是一封简体中文邮件，请查收。", "zh-Hans", 4)).toBe(false);
  });

  test("uses subjects and snippets before bodies are loaded", () => {
    const detail = {
      thread: { subject: "Your weekly product digest" },
      messages: [
        {
          subject: "Your weekly product digest",
          snippet: "This week we shipped faster IMAP sync.",
        },
      ],
    } as unknown as ThreadDetail;
    expect(threadNeedsTranslation(detail, "zh-Hans")).toBe(true);
  });

  test("maps system locales to translation targets", () => {
    expect(targetForLocale("zh-Hans-CN")).toBe("zh-Hans");
    expect(targetForLocale("zh-TW")).toBe("zh-Hant");
    expect(targetForLocale("en-US")).toBe("en");
    expect(targetForLocale("fr-FR")).toBe("fr");
    expect(defaultTranslateTarget(["en-US", "zh-Hans-CN"])).toBe("zh-Hans");
    expect(defaultTranslateTarget(["en-US"])).toBe("en");
  });
});