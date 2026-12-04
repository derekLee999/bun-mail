import { describe, expect, test } from "bun:test";
import {
  DEFAULT_LIST_WIDTH,
  LIST_WIDTH_BREAKPOINT,
  LIST_WIDTH_MAX_RATIO,
  LIST_WIDTH_MIN_RATIO,
  NARROW_LIST_WIDTH,
  clampListWidth,
  defaultListWidth,
  listWidthBounds,
  parseStoredListWidth,
} from "../web/src/lib/list-layout.ts";

describe("thread list width", () => {
  test("defaults match the wide and compact layouts", () => {
    expect(defaultListWidth(1280)).toBe(DEFAULT_LIST_WIDTH);
    expect(defaultListWidth(LIST_WIDTH_BREAKPOINT + 1)).toBe(DEFAULT_LIST_WIDTH);
    expect(defaultListWidth(LIST_WIDTH_BREAKPOINT)).toBe(NARROW_LIST_WIDTH);
    expect(defaultListWidth(960)).toBe(NARROW_LIST_WIDTH);
  });

  test("the draggable range is 70% to 150% of the default width", () => {
    expect(listWidthBounds(1280)).toEqual({
      min: DEFAULT_LIST_WIDTH * LIST_WIDTH_MIN_RATIO,
      max: DEFAULT_LIST_WIDTH * LIST_WIDTH_MAX_RATIO,
    });
    expect(listWidthBounds(1100)).toEqual({
      min: NARROW_LIST_WIDTH * LIST_WIDTH_MIN_RATIO,
      max: NARROW_LIST_WIDTH * LIST_WIDTH_MAX_RATIO,
    });
  });

  test("clamps widths outside the range", () => {
    expect(clampListWidth(100, 1280)).toBe(DEFAULT_LIST_WIDTH * LIST_WIDTH_MIN_RATIO);
    expect(clampListWidth(1000, 1280)).toBe(DEFAULT_LIST_WIDTH * LIST_WIDTH_MAX_RATIO);
    // A remembered wide width is re-clamped for the compact layout.
    expect(clampListWidth(460, 1100)).toBe(NARROW_LIST_WIDTH * LIST_WIDTH_MAX_RATIO);
    expect(clampListWidth(460, 1280)).toBe(460);
  });

  test("invalid widths fall back to the layout default", () => {
    expect(clampListWidth(Number.NaN, 1280)).toBe(DEFAULT_LIST_WIDTH);
    expect(clampListWidth(Number.POSITIVE_INFINITY, 1100)).toBe(NARROW_LIST_WIDTH);
  });

  test("only positive finite stored widths are restored", () => {
    expect(parseStoredListWidth("320.5")).toBe(320.5);
    expect(parseStoredListWidth("315")).toBe(315);
    expect(parseStoredListWidth(null)).toBeNull();
    expect(parseStoredListWidth("")).toBeNull();
    expect(parseStoredListWidth("  ")).toBeNull();
    expect(parseStoredListWidth("abc")).toBeNull();
    expect(parseStoredListWidth("-40")).toBeNull();
    expect(parseStoredListWidth("NaN")).toBeNull();
  });
});
