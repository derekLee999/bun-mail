/**
 * Date buckets for the thread list.
 *
 * The list is sorted newest first, so the headers appear in reading order:
 * today → yesterday → this week → month (November, October…). Older months
 * that are not in the current year keep the year prefix so December 2025 and
 * December 2026 do not collapse into one header.
 */

import type { Locale } from "@shared/i18n/index.ts";
import { fixedT } from "./i18n-fixed.ts";

export interface DateGroup<T> {
  label: string;
  threads: T[];
}

// Chinese month headers name the month ("十一月"); English uses the locale's
// long month name.
const MONTH_LABELS = [
  "一月",
  "二月",
  "三月",
  "四月",
  "五月",
  "六月",
  "七月",
  "八月",
  "九月",
  "十月",
  "十一月",
  "十二月",
] as const;

/** Local midnight of the given calendar day. */
function dayStart(year: number, month: number, day: number): Date {
  return new Date(year, month, day);
}

function threadDay(time: number): Date {
  const date = new Date(time);
  return dayStart(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * Groups threads into today / yesterday / this week / month buckets,
 * preserving the order in which each bucket first appears.
 *
 * "This week" starts on Monday in Chinese and on Sunday in English, and only
 * holds days between the start of the week and yesterday; today and yesterday
 * always have their own headers.
 */
export function groupThreadsByDate<T extends { lastDate: string }>(
  threads: T[],
  now: Date = new Date(),
  locale: Locale,
): DateGroup<T>[] {
  const t = fixedT(locale);
  const today = dayStart(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = dayStart(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const weekdayIndex = locale === "zh-CN" ? (now.getDay() + 6) % 7 : now.getDay();
  const weekStart = dayStart(now.getFullYear(), now.getMonth(), now.getDate() - weekdayIndex);

  const todayTime = today.getTime();
  const yesterdayTime = yesterday.getTime();
  const weekStartTime = weekStart.getTime();
  const currentYear = now.getFullYear();

  const groups: DateGroup<T>[] = [];
  const byKey = new Map<string, DateGroup<T>>();

  for (const thread of threads) {
    const parsed = new Date(thread.lastDate);
    let key: string;
    let label: string;

    if (Number.isNaN(parsed.getTime())) {
      key = "unknown";
      label = t("list.group.earlier");
    } else {
      const day = threadDay(parsed.getTime());
      const dayTime = day.getTime();
      if (dayTime >= todayTime) {
        // Future timestamps (clock skew on the mail server) stay with today
        // instead of creating a header above it.
        key = "today";
        label = t("list.group.today");
      } else if (dayTime === yesterdayTime) {
        key = "yesterday";
        label = t("list.group.yesterday");
      } else if (dayTime >= weekStartTime) {
        key = "week";
        label = t("list.group.thisWeek");
      } else {
        const year = day.getFullYear();
        const month = day.getMonth();
        key = `month:${year}-${month}`;
        label =
          locale === "zh-CN"
            ? year === currentYear
              ? MONTH_LABELS[month]
              : `${year}年${MONTH_LABELS[month]}`
            : day.toLocaleDateString(
                "en",
                year === currentYear ? { month: "long" } : { month: "long", year: "numeric" },
              );
      }
    }

    let group = byKey.get(key);
    if (!group) {
      group = { label, threads: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.threads.push(thread);
  }

  return groups;
}