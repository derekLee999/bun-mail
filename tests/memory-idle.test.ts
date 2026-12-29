import { describe, expect, test } from "bun:test";
import {
  idleForMs,
  looksLikeSleep,
  shouldTrimCaches,
  type IdleWindow,
} from "../src/idle.ts";

const MINUTE = 60_000;

function state(hiddenSince: number | null, lastRequestAt: number): IdleWindow {
  return { hiddenSince, lastRequestAt };
}

describe("background idle policy", () => {
  test("an in-use window that keeps polling is never idle", () => {
    // The renderer polls the account list every 15 s while visible, so a
    // visible page always has a recent request.
    const visible = state(null, 9 * MINUTE + 45_000);
    expect(idleForMs(visible, 10 * MINUTE)).toBe(15_000);
    expect(shouldTrimCaches(visible, 10 * MINUTE, 10 * MINUTE)).toBe(false);
  });

  test("the background timestamp wins over stale polling from an out-of-use page", () => {
    const hidden = state(1 * MINUTE, 9 * MINUTE);
    // The page polled at minute 9, but the window was closed at minute 1.
    expect(idleForMs(hidden, 12 * MINUTE)).toBe(11 * MINUTE);
    expect(shouldTrimCaches(hidden, 12 * MINUTE, 10 * MINUTE)).toBe(true);
  });

  test("the cache tier fires at its threshold", () => {
    const hidden = state(0, 0);
    expect(shouldTrimCaches(hidden, 9 * MINUTE, 10 * MINUTE)).toBe(false);
    expect(shouldTrimCaches(hidden, 10 * MINUTE, 10 * MINUTE)).toBe(true);
  });

  test("a zero threshold disables the tier", () => {
    const hidden = state(0, 0);
    expect(shouldTrimCaches(hidden, 24 * 60 * MINUTE, 0)).toBe(false);
  });

  test("request silence is the fallback when no visibility was reported", () => {
    // A renderer that vanished without reporting (crash, dev browser closed).
    const silent = state(null, MINUTE);
    expect(shouldTrimCaches(silent, 12 * MINUTE, 10 * MINUTE)).toBe(true);
  });

  test("the idle duration never goes negative", () => {
    expect(idleForMs(state(5 * MINUTE, 0), MINUTE)).toBe(0);
  });
});

describe("sleeping machine", () => {
  const INTERVAL = 30_000;

  test("a sweep on time is not a sleeping machine", () => {
    expect(looksLikeSleep(INTERVAL, INTERVAL)).toBe(false);
  });

  test("a busy event loop is not a sleeping machine", () => {
    // The sweep was late, but not late enough to be a sleeping Mac.
    expect(looksLikeSleep(45_000, INTERVAL)).toBe(false);
  });

  test("a gap of hours means the machine slept", () => {
    expect(looksLikeSleep(8 * 60 * MINUTE, INTERVAL)).toBe(true);
  });
});
