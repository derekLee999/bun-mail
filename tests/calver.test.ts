import { describe, expect, test } from "bun:test";
import {
  compareCalVer,
  formatCalVer,
  latestReleaseTag,
  nextCalVer,
  nextVersionFromTags,
  parseCalVer,
  parseReleaseTag,
  releaseMonth,
  RELEASE_TIMEZONE,
} from "../scripts/calver.ts";

const at = (iso: string): Date => new Date(iso);

describe("CalVer format", () => {
  test("parses and formats YY.MM.PATCH without leading zero months", () => {
    const parsed = parseCalVer("26.12.0");
    expect(parsed).toEqual({ year: 26, month: 12, patch: 0 });
    expect(formatCalVer(parsed!)).toBe("26.12.0");
    expect(parseCalVer("v27.1.10")).toEqual({ year: 27, month: 1, patch: 10 });
    expect(parseReleaseTag("v27.1.10")).toEqual({ year: 27, month: 1, patch: 10 });
    expect(parseReleaseTag("27.1.10")).toBeNull();
  });

  test("rejects malformed months, leading zeros and missing parts", () => {
    for (const bad of ["26.0.0", "26.13.0", "26.012.0", "26.12.01", "26.12", "26.12.0.1", "26.12.0-beta.1"]) {
      expect(parseCalVer(bad)).toBeNull();
    }
  });

  test("uses the Asia/Shanghai calendar day for release dates", () => {
    expect(RELEASE_TIMEZONE).toBe("Asia/Shanghai");
    // 2026-12-31T16:30Z is already 2027-01-01 in Asia/Shanghai.
    expect(releaseMonth(at("2026-12-31T16:30:00Z")).date).toBe("2027-01-01");
    expect(releaseMonth(at("2026-12-31T15:30:00Z")).date).toBe("2026-12-31");
  });
});

describe("CalVer release sequence", () => {
  test("starts a month at patch 0 when there is no earlier release", () => {
    expect(nextVersionFromTags([], at("2026-12-01T04:00:00Z"))).toBe("26.12.0");
    expect(nextVersionFromTags([], at("2027-02-01T04:00:00Z"))).toBe("27.2.0");
  });

  test("increments patch for another release in the same month", () => {
    expect(nextCalVer("v26.12.0", at("2026-12-05T04:00:00Z"))).toBe("26.12.1");
    expect(nextVersionFromTags(["v26.12.9"], at("2026-12-29T12:00:00+08:00"))).toBe("26.12.10");
  });

  test("resets patch when the month or year changes", () => {
    expect(nextCalVer("v26.11.7", at("2026-12-01T04:00:00Z"))).toBe("26.12.0");
    expect(nextCalVer("v26.12.7", at("2027-01-03T04:00:00Z"))).toBe("27.1.0");
  });

  test("compares numerically rather than as strings", () => {
    expect(compareCalVer({ year: 27, month: 10, patch: 0 }, { year: 27, month: 9, patch: 0 })).toBe(1);
    expect(compareCalVer({ year: 26, month: 12, patch: 10 }, { year: 26, month: 12, patch: 9 })).toBe(1);
    expect(latestReleaseTag(["v27.9.0", "v27.10.0", "v26.12.99"])).toBe("v27.10.0");
    expect(nextVersionFromTags(["v27.9.0", "v27.10.9"], at("2027-10-15T04:00:00Z"))).toBe("27.10.10");
  });

  test("uses the release timezone at the month turn", () => {
    expect(nextVersionFromTags(["v26.12.9"], at("2026-12-31T16:30:00Z"))).toBe("27.1.0");
    expect(nextVersionFromTags(["v26.12.9"], at("2026-12-31T15:30:00Z"))).toBe("26.12.10");
  });

  test("ignores legacy SemVer tags before the CalVer migration", () => {
    expect(latestReleaseTag(["v0.3.0", "v1.2.3"])).toBeNull();
    expect(nextVersionFromTags(["v0.3.0", "v1.2.3"], at("2026-12-29T12:00:00+08:00"))).toBe("26.12.0");
  });

  test("refuses a version when the clock is before the last release", () => {
    expect(() => nextCalVer("v27.1.0", at("2026-12-29T12:00:00+08:00"))).toThrow();
    expect(() => nextCalVer("v26.13.0", at("2026-12-29T12:00:00+08:00"))).toThrow();
  });
});
