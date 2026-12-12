import { describe, expect, test } from "bun:test";
import {
  DEFAULT_LIST_WIDTH,
  DEFAULT_SIDEBAR_WIDTH,
  LIST_WIDTH_BREAKPOINT,
  LIST_WIDTH_MAX_RATIO,
  LIST_WIDTH_MIN_RATIO,
  NARROW_LIST_WIDTH,
  READER_HIDDEN_BREAKPOINT,
  clampListWidth,
  defaultListWidth,
  listWidthBounds,
  parseStoredListWidth,
  readerMinWidth,
  sidebarWidth,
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

  test("the reader keeps at least the width the list may reach", () => {
    expect(readerMinWidth(1280)).toBe(DEFAULT_LIST_WIDTH * LIST_WIDTH_MAX_RATIO);
    expect(readerMinWidth(1100)).toBe(NARROW_LIST_WIDTH * LIST_WIDTH_MAX_RATIO);
    // Below the breakpoint the reader is hidden, so it needs no room.
    expect(readerMinWidth(READER_HIDDEN_BREAKPOINT)).toBe(0);
  });

  test("the list never grows past the room the reader keeps", () => {
    const bounds = listWidthBounds(1280);
    expect(
      sidebarWidth(1280) + bounds.max + readerMinWidth(1280),
    ).toBeLessThanOrEqual(1280);
    // A narrow window has to give the list less, so the reader keeps its size.
    const narrow = listWidthBounds(1000);
    expect(narrow.max).toBeLessThan(NARROW_LIST_WIDTH * LIST_WIDTH_MAX_RATIO);
    expect(
      sidebarWidth(1000) + narrow.max + readerMinWidth(1000),
    ).toBeLessThanOrEqual(1000);
    expect(narrow.max).toBeGreaterThanOrEqual(narrow.min);
  });

  test("the sidebar widths follow the layout", () => {
    expect(sidebarWidth(1280)).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(sidebarWidth(LIST_WIDTH_BREAKPOINT)).toBeLessThan(DEFAULT_SIDEBAR_WIDTH);
    expect(sidebarWidth(READER_HIDDEN_BREAKPOINT)).toBeLessThan(DEFAULT_SIDEBAR_WIDTH);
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
