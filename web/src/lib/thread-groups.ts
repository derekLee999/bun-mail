/**
 * Date buckets for the thread list.
 *
 * The list is sorted newest first, so the headers appear in reading order:
 * 今天 → 昨天 → 本周 → 月份（十一月、十月……）。Older months that are not in
 * the current year keep the year prefix so December 2025 and December 2026 do
 * not collapse into one header.
 */

export interface DateGroup<T> {
  label: string;
  threads: T[];
}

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
 * Groups threads into 今天 / 昨天 / 本周 / 月份 buckets, preserving the order
 * in which each bucket first appears.
 *
 * "本周" follows the Chinese calendar convention (week starts Monday) and only
 * holds days between the start of this week and yesterday; today and yesterday
 * always have their own headers.
 */
export function groupThreadsByDate<T extends { lastDate: string }>(
  threads: T[],
  now: Date = new Date(),
): DateGroup<T>[] {
  const today = dayStart(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = dayStart(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const weekdayIndex = (now.getDay() + 6) % 7; // Monday = 0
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
      label = "更早";
    } else {
      const day = threadDay(parsed.getTime());
      const dayTime = day.getTime();
      if (dayTime >= todayTime) {
        // Future timestamps (clock skew on the mail server) stay with today
        // instead of creating a header above it.
        key = "today";
        label = "今天";
      } else if (dayTime === yesterdayTime) {
        key = "yesterday";
        label = "昨天";
      } else if (dayTime >= weekStartTime) {
        key = "week";
        label = "本周";
      } else {
        const year = day.getFullYear();
        const month = day.getMonth();
        key = `month:${year}-${month}`;
        label =
          year === currentYear ? MONTH_LABELS[month] : `${year}年${MONTH_LABELS[month]}`;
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