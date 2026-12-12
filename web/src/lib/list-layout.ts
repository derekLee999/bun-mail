/**
 * Geometry of the thread list column and the draggable divider between the
 * list and the reader.
 *
 * The defaults mirror `styles.css`: the glass layout gives the list 315px on
 * wide windows and 270px below the 1180px breakpoint. The divider can stretch
 * the column to 150% of that default and squeeze it down to 70%. Keep these
 * numbers in sync with the `.app` grid rules in `styles.css`.
 *
 * The sidebar widths live here too because the reader's floor depends on them:
 * the reader never gets narrower than the widest the list may become, so the
 * list may only grow into the room the reader keeps. Changing a sidebar width
 * in the CSS without changing it here would break that cap.
 */

/** List column width in the regular, wide-window layout. */
export const DEFAULT_LIST_WIDTH = 315;
/** List column width in the compact layout below `LIST_WIDTH_BREAKPOINT`. */
export const NARROW_LIST_WIDTH = 270;
/** Viewport width where the compact layout starts (`@media (max-width: 1180px)`). */
export const LIST_WIDTH_BREAKPOINT = 1180;
/** Viewport width where the reader is hidden (`@media (max-width: 940px)`). */
export const READER_HIDDEN_BREAKPOINT = 940;
/** Sidebar column width in the regular, wide-window layout. */
export const DEFAULT_SIDEBAR_WIDTH = 236;
/** Sidebar column width in the compact layout below `LIST_WIDTH_BREAKPOINT`. */
export const NARROW_SIDEBAR_WIDTH = 224;
/** Sidebar column width in the layout without a reader. */
export const COMPACT_SIDEBAR_WIDTH = 210;
/** The divider can shrink the list to 70% of its default width. */
export const LIST_WIDTH_MIN_RATIO = 0.7;
/** The divider can grow the list to 150% of its default width. */
export const LIST_WIDTH_MAX_RATIO = 1.5;

/** localStorage key that remembers the width picked by dragging. */
const LIST_WIDTH_STORAGE_KEY = "bunmail.listWidth";

export interface ListWidthBounds {
  min: number;
  max: number;
}

/** Default list width for the layout currently in use at this viewport. */
export function defaultListWidth(viewportWidth: number): number {
  return viewportWidth <= LIST_WIDTH_BREAKPOINT ? NARROW_LIST_WIDTH : DEFAULT_LIST_WIDTH;
}

/** Sidebar width of the layout currently in use at this viewport. */
export function sidebarWidth(viewportWidth: number): number {
  if (viewportWidth <= READER_HIDDEN_BREAKPOINT) return COMPACT_SIDEBAR_WIDTH;
  if (viewportWidth <= LIST_WIDTH_BREAKPOINT) return NARROW_SIDEBAR_WIDTH;
  return DEFAULT_SIDEBAR_WIDTH;
}

/**
 * The reader keeps at least the width the list may reach, so dragging the
 * divider can never squeeze the mail away. Below the breakpoint that hides the
 * reader there is nothing to protect.
 */
export function readerMinWidth(viewportWidth: number): number {
  if (viewportWidth <= READER_HIDDEN_BREAKPOINT) return 0;
  return defaultListWidth(viewportWidth) * LIST_WIDTH_MAX_RATIO;
}

/**
 * Draggable range, relative to the current layout's default width. The upper
 * bound also leaves room for the reader, which never gets narrower than the
 * list's widest size.
 */
export function listWidthBounds(viewportWidth: number): ListWidthBounds {
  const base = defaultListWidth(viewportWidth);
  const min = base * LIST_WIDTH_MIN_RATIO;
  const max = base * LIST_WIDTH_MAX_RATIO;
  if (viewportWidth <= READER_HIDDEN_BREAKPOINT) return { min, max };
  const room = viewportWidth - sidebarWidth(viewportWidth) - readerMinWidth(viewportWidth);
  return { min, max: Math.max(min, Math.min(max, room)) };
}

/** Clamp a candidate width to the draggable range; invalid values fall back. */
export function clampListWidth(width: number, viewportWidth: number): number {
  if (!Number.isFinite(width)) return defaultListWidth(viewportWidth);
  const bounds = listWidthBounds(viewportWidth);
  return Math.min(bounds.max, Math.max(bounds.min, width));
}

/** Parse one stored width; anything other than a positive number is ignored. */
export function parseStoredListWidth(raw: string | null): number | null {
  if (raw == null || raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function loadListWidth(): number | null {
  try {
    return parseStoredListWidth(localStorage.getItem(LIST_WIDTH_STORAGE_KEY));
  } catch {
    // Storage can be unavailable; fall back to the layout default.
    return null;
  }
}

export function saveListWidth(width: number): void {
  try {
    localStorage.setItem(LIST_WIDTH_STORAGE_KEY, String(width));
  } catch {
    // The width still applies for this session.
  }
}

export function clearListWidth(): void {
  try {
    localStorage.removeItem(LIST_WIDTH_STORAGE_KEY);
  } catch {
    // The layout still falls back to its CSS default.
  }
}
