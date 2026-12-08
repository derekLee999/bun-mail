import { describe, expect, test } from "bun:test";
import { groupThreadsByDate } from "../web/src/lib/thread-groups.ts";

interface Row {
  id: number;
  lastDate: string;
}

/** Local wall-clock ISO string, so the tests do not depend on the TZ. */
function at(year: number, month: number, day: number, hour = 12): string {
  return new Date(year, month - 1, day, hour, 0, 0).toISOString();
}

function rows(...dates: string[]): Row[] {
  return dates.map((lastDate, index) => ({ id: index + 1, lastDate }));
}

const labels = <T>(grouped: { label: string; threads: T[] }[]) => grouped.map((group) => group.label);

describe("thread list date groups", () => {
  // 2026-12-02 is a Wednesday; the week starts on Monday 2026-11-30.
  const now = new Date(2026, 11, 2, 15, 0, 0);

  test("buckets today, yesterday, this week and older months", () => {
    const grouped = groupThreadsByDate(
      rows(
        at(2026, 12, 2, 9),
        at(2026, 12, 2, 8),
        at(2026, 12, 1, 22),
        at(2026, 11, 30, 10),
        at(2026, 11, 28, 10),
        at(2026, 10, 15, 10),
      ),
      now,
      "zh-CN",
    );

    expect(labels(grouped)).toEqual(["今天", "昨天", "本周", "十一月", "十月"]);
    expect(grouped[0].threads.map((thread) => thread.id)).toEqual([1, 2]);
    expect(grouped[2].threads.map((thread) => thread.id)).toEqual([4]);
  });

  test("keeps an older year in the month header", () => {
    const grouped = groupThreadsByDate(
      rows(at(2025, 12, 20, 10), at(2025, 11, 30, 10), at(2024, 11, 1, 10)),
      now,
      "zh-CN",
    );
    expect(labels(grouped)).toEqual(["2025年十二月", "2025年十一月", "2024年十一月"]);
  });

  test("has no 本周 header on a Monday", () => {
    const monday = new Date(2026, 10, 30, 12, 0, 0); // 2026-11-30
    const grouped = groupThreadsByDate(
      rows(at(2026, 11, 30, 9), at(2026, 11, 29, 9), at(2026, 11, 28, 9)),
      monday,
      "zh-CN",
    );
    expect(labels(grouped)).toEqual(["今天", "昨天", "十一月"]);
  });

  test("puts yesterday from another month into 昨天", () => {
    const firstOfDecember = new Date(2026, 11, 1, 12, 0, 0); // Tuesday
    const grouped = groupThreadsByDate(
      rows(at(2026, 12, 1, 9), at(2026, 11, 30, 9), at(2026, 11, 28, 9)),
      firstOfDecember,
      "zh-CN",
    );
    expect(labels(grouped)).toEqual(["今天", "昨天", "十一月"]);
  });

  test("keeps future timestamps in 今天", () => {
    const grouped = groupThreadsByDate(rows(at(2026, 12, 4, 9)), now, "zh-CN");
    expect(labels(grouped)).toEqual(["今天"]);
  });

  test("falls back to 更早 for unparsable dates", () => {
    const grouped = groupThreadsByDate(rows("not-a-date", at(2026, 12, 2, 9)), now, "zh-CN");
    expect(labels(grouped)).toEqual(["更早", "今天"]);
  });

  test("preserves first-seen order and skips empty buckets", () => {
    const grouped = groupThreadsByDate(
      rows(at(2026, 12, 2, 9), at(2026, 10, 1, 9), at(2026, 12, 1, 9)),
      now,
      "zh-CN",
    );
    expect(labels(grouped)).toEqual(["今天", "十月", "昨天"]);
    expect(grouped.reduce((count, group) => count + group.threads.length, 0)).toBe(3);
  });

  test("returns no groups for an empty list", () => {
    expect(groupThreadsByDate([], now, "zh-CN")).toEqual([]);
  });

  test("defaults to the current date", () => {
    const grouped = groupThreadsByDate(rows(new Date().toISOString()), undefined, "zh-CN");
    expect(labels(grouped)).toEqual(["今天"]);
  });

  test("English starts the week on Sunday and names months in English", () => {
    // 2026-12-02 is a Wednesday; the English week starts on Sunday 2026-11-29,
    // so Monday 2026-11-30 still belongs to this week.
    const grouped = groupThreadsByDate(
      rows(at(2026, 12, 2, 9), at(2026, 12, 1, 22), at(2026, 11, 30, 10), at(2026, 11, 28, 10)),
      now,
      "en",
    );
    expect(labels(grouped)).toEqual(["Today", "Yesterday", "This week", "November"]);
  });
});