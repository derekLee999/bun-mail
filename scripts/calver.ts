/**
 * Calendar Versioning rules for Bun Mail releases.
 *
 * Releases use YY.MM.PATCH: the last two digits of the release year, the
 * release month without a leading zero (1..12), and a patch number that
 * starts at 0 in each month and increases by one for every release in that
 * month. The release date is always taken in RELEASE_TIMEZONE.
 */

export const RELEASE_TIMEZONE = "Asia/Shanghai";

export interface CalVer {
  /** Last two digits of the release year (26 for 2026). */
  year: number;
  /** Release month, 1..12. */
  month: number;
  /** Release number within the month, from 0. */
  patch: number;
}

/** CalVer tag written before the project moved to CalVer (v0.x/v1.x). */
export function isLegacySemVerTag(tag: string): boolean {
  const match = /^v?(\d+)\./.exec(tag);
  return match !== null && Number(match[1]) < 20;
}

const CALVER_PATTERN = /^v?(\d{2})\.(1[0-2]|[1-9])\.(0|[1-9]\d*)$/;

/** Parses a CalVer string or tag, returning null when it is not valid. */
export function parseCalVer(input: string): CalVer | null {
  const match = CALVER_PATTERN.exec(input.trim());
  if (!match) return null;
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function formatCalVer(version: CalVer): string {
  return `${String(version.year).padStart(2, "0")}.${version.month}.${version.patch}`;
}

/** Numeric comparison: year, then month, then patch. */
export function compareCalVer(left: CalVer, right: CalVer): number {
  for (const key of ["year", "month", "patch"] as const) {
    const delta = left[key] - right[key];
    if (delta !== 0) return delta < 0 ? -1 : 1;
  }
  return 0;
}

export interface ReleaseMonth {
  /** Four-digit calendar year in the release timezone. */
  year: number;
  month: number;
  day: number;
  /** YYYY-MM-DD in the release timezone. */
  date: string;
}

/**
 * The calendar day on which a release happens. `now` is an instant; the
 * timezone decides which day/month/year it belongs to.
 */
export function releaseMonth(
  now: Date,
  timeZone = RELEASE_TIMEZONE,
): ReleaseMonth {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(now);
  const value = (type: "year" | "month" | "day"): number => {
    const part = parts.find((item) => item.type === type)?.value;
    if (part === undefined) throw new Error(`无法在时区 ${timeZone} 解析日期`);
    return Number(part);
  };
  const year = value("year");
  const month = value("month");
  const day = value("day");
  return {
    year,
    month,
    day,
    date: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
  };
}

/**
 * Whether a Git tag is a formal CalVer release tag. Legacy SemVer tags from
 * before the CalVer migration (v0.x, v1.x) are deliberately excluded; a
 * CalVer year starts at 20 in this project's tags.
 */
export function parseReleaseTag(tag: string): CalVer | null {
  if (!tag.startsWith("v")) return null;
  const parsed = parseCalVer(tag);
  if (!parsed || parsed.year < 20) return null;
  return parsed;
}

/** Latest formal release tag by numeric precedence, or null when none exists. */
export function latestReleaseTag(tags: readonly string[]): string | null {
  let best: { tag: string; version: CalVer } | null = null;
  for (const tag of tags) {
    const version = parseReleaseTag(tag);
    if (!version) continue;
    if (!best || compareCalVer(version, best.version) > 0) {
      best = { tag, version };
    }
  }
  return best?.tag ?? null;
}

/**
 * Compute the next formal version for the release date `now`.
 *
 * `lastTag` is normally latestReleaseTag(...). Legacy SemVer tags are
 * ignored. A release date earlier than the latest release is refused rather
 * than generating a version that sorts below an already published one.
 */
export function nextCalVer(
  lastTag: string | null,
  now: Date = new Date(),
  timeZone = RELEASE_TIMEZONE,
): string {
  let last: CalVer | null = null;
  if (lastTag !== null) {
    last = parseReleaseTag(lastTag);
    if (!last && !isLegacySemVerTag(lastTag)) {
      throw new Error(`不是有效的 CalVer 发布标签: ${lastTag}`);
    }
  }

  const month = releaseMonth(now, timeZone);
  const current = { year: month.year % 100, month: month.month, patch: 0 };

  if (last) {
    if (
      last.year > current.year ||
      (last.year === current.year && last.month > current.month)
    ) {
      throw new Error(
        `发布月份 ${month.date} 早于最近正式版本 ${lastTag}，请检查日期或时区 ${timeZone}`,
      );
    }
    if (last.year === current.year && last.month === current.month) {
      return formatCalVer({ ...current, patch: last.patch + 1 });
    }
  }
  return formatCalVer(current);
}

/** Latest formal tag from a tag list, then the next version for `now`. */
export function nextVersionFromTags(
  tags: readonly string[],
  now: Date = new Date(),
  timeZone = RELEASE_TIMEZONE,
): string {
  return nextCalVer(latestReleaseTag(tags), now, timeZone);
}
