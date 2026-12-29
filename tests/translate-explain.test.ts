import { describe, expect, test } from "bun:test";
import { parseAiExplanation } from "../src/translate/ai.ts";

describe("AI explanation replies", () => {
  test("reads the structured answer", () => {
    const explanation = parseAiExplanation(
      JSON.stringify({
        term: "reconcile",
        translation: "核对",
        meaning: "在这封邮件里指把两边的账目对上，而不只是“和解”。",
        notes: ["常用于财务或账务场景。"],
      }),
    );
    expect(explanation.term).toBe("reconcile");
    expect(explanation.translation).toBe("核对");
    expect(explanation.meaning).toContain("账目");
    expect(explanation.notes).toEqual(["常用于财务或账务场景。"]);
  });

  test("accepts a fenced JSON answer and cleans bullet prefixes", () => {
    const explanation = parseAiExplanation(
      '```json\n{"term":"","translation":"","meaning":"这是对上一句的补充。","notes":["- 语气比较正式"]}\n```',
    );
    expect(explanation.translation).toBeUndefined();
    expect(explanation.term).toBeUndefined();
    expect(explanation.notes).toEqual(["语气比较正式"]);
  });

  test("keeps a prose answer as the meaning", () => {
    const explanation = parseAiExplanation(
      "Here it means that the sender will follow up next week.",
    );
    expect(explanation.meaning).toContain("follow up");
    expect(explanation.notes).toEqual([]);
  });

  test("falls back to the translation when meaning is missing", () => {
    const explanation = parseAiExplanation(
      JSON.stringify({ translation: "尽快回复", meaning: "" }),
    );
    expect(explanation.meaning).toBe("尽快回复");
    expect(explanation.translation).toBeUndefined();
  });

  test("caps and de-duplicates notes", () => {
    const explanation = parseAiExplanation(
      JSON.stringify({
        meaning: "一段解释。",
        notes: ["一", "二", "一", "三", "四"],
      }),
    );
    expect(explanation.notes).toEqual(["一", "二", "三"]);
  });

  test("a single notes string becomes one note", () => {
    const explanation = parseAiExplanation(
      JSON.stringify({ meaning: "一段解释。", notes: "语气比较正式" }),
    );
    expect(explanation.notes).toEqual(["语气比较正式"]);
  });

  test("an empty answer is an error", () => {
    expect(() => parseAiExplanation("   ")).toThrow();
    expect(() => parseAiExplanation('{"meaning":"","translation":""}')).toThrow();
  });
});
