import { describe, expect, test } from "bun:test";
import type { Locale } from "@shared/i18n/index.ts";
import { fullDate, joinNames, listDate } from "../web/src/lib/format.ts";

const LOCALES: Locale[] = ["en", "zh-CN"];

/**
 * The date and name formatters are built once per locale and reused. Their
 * output must stay exactly what the plain `Intl` calls produced, so every
 * case here compares against those calls.
 */
describe("cached formatters", () => {
  test("listDate matches the plain Intl calls", () => {
    const now = new Date();
    const samples = [
      new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 30),
      new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2, 10, 30),
      new Date(now.getFullYear(), now.getMonth() - 1, 15, 10, 30),
      new Date(now.getFullYear() - 2, 4, 17, 10, 30),
    ];
    for (const locale of LOCALES) {
      for (const date of samples) {
        const sameDay =
          date.getFullYear() === now.getFullYear() &&
          date.getMonth() === now.getMonth() &&
          date.getDate() === now.getDate();
        const diffDays = (now.getTime() - date.getTime()) / 86_400_000;
        const expected = sameDay
          ? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
          : diffDays < 7 && diffDays >= 0
            ? date.toLocaleDateString(locale, { weekday: "short" })
            : date.getFullYear() === now.getFullYear()
              ? date.toLocaleDateString(locale, { month: "numeric", day: "numeric" })
              : date.toLocaleDateString(locale, {
                  year: "numeric",
                  month: "numeric",
                  day: "numeric",
                });
        expect(listDate(date.toISOString(), locale)).toBe(expected);
      }
    }
  });

  test("listDate leaves an unusable date empty", () => {
    for (const locale of LOCALES) {
      expect(listDate("not-a-date", locale)).toBe("");
    }
  });

  test("fullDate matches the plain Intl call", () => {
    const date = new Date("2026-01-05T10:30:00Z");
    for (const locale of LOCALES) {
      const expected = date.toLocaleString(locale, {
        year: "numeric",
        month: "long",
        day: "numeric",
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
      expect(fullDate(date.toISOString(), locale)).toBe(expected);
    }
  });

  test("fullDate leaves a missing or unusable date empty", () => {
    for (const locale of LOCALES) {
      expect(fullDate(null, locale)).toBe("");
      expect(fullDate(undefined, locale)).toBe("");
      expect(fullDate("not-a-date", locale)).toBe("");
    }
  });

  test("joinNames matches the plain Intl call", () => {
    const names = ["Alice Smith", "Bob", "Carol Jones"];
    for (const locale of LOCALES) {
      const expected =
        locale === "zh-CN"
          ? names.join("、")
          : new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(names);
      expect(joinNames(names, locale)).toBe(expected);
    }
  });

  test("joinNames handles an empty list", () => {
    for (const locale of LOCALES) {
      const expected =
        locale === "zh-CN"
          ? ""
          : new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format([]);
      expect(joinNames([], locale)).toBe(expected);
    }
  });

  test("the same locale keeps returning the same text", () => {
    const date = new Date("2024-05-17T10:30:00Z").toISOString();
    for (const locale of LOCALES) {
      const first = listDate(date, locale);
      const second = listDate(date, locale);
      expect(second).toBe(first);
    }
  });
});
