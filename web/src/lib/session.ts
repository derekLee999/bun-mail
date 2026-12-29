import type { MailboxRole } from "@shared/types";
import type { Selection } from "../types.ts";

/**
 * UI state that survives a renderer reload.
 *
 * The Rust shell reloads a background webview after a long absence to give
 * the WebKit process's memory back. A reload is invisible while the window is
 * closed or behind another app, but it must not lose the mailbox, open
 * conversation or reading position the user left behind, so those are
 * mirrored into
 * `sessionStorage`:
 *
 *   * `sessionStorage` lives as long as the window, so it survives the idle
 *     reload but a fresh app launch starts from the default inbox instead of
 *     resurrecting an old conversation.
 *   * Only ids/positions are stored, never mail content.
 */

export interface ScrollPositions {
  sidebar: number;
  list: number;
  reader: number;
}

export interface UiSnapshot {
  selection: Selection;
  threadId: number | null;
  scroll: ScrollPositions;
  savedAt: number;
}

const STORAGE_KEY = "bunmail.session";

const MAILBOX_ROLES: readonly MailboxRole[] = [
  "inbox",
  "sent",
  "drafts",
  "trash",
  "spam",
  "archive",
  "all",
  "custom",
];

export const EMPTY_SCROLL: ScrollPositions = { sidebar: 0, list: 0, reader: 0 };

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Rebuilds a `Selection` from persisted JSON. Unknown shapes are ignored: a
 * stale or hand-edited snapshot must fall back to the default inbox instead of
 * breaking the boot path.
 */
export function parseSelection(value: unknown): Selection | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  switch (record.kind) {
    case "unified":
      return { kind: "unified" };
    case "sent":
      return { kind: "sent" };
    case "account": {
      const accountId = readString(record.accountId);
      return accountId ? { kind: "account", accountId } : null;
    }
    case "flagged": {
      const accountId = readString(record.accountId);
      return accountId ? { kind: "flagged", accountId } : null;
    }
    case "mailbox": {
      const accountId = readString(record.accountId);
      const path = readString(record.path);
      const role = record.role as MailboxRole;
      if (!accountId || !path || !MAILBOX_ROLES.includes(role)) return null;
      return { kind: "mailbox", accountId, path, role };
    }
    default:
      return null;
  }
}

function parseScroll(value: unknown): ScrollPositions {
  if (!value || typeof value !== "object") return { ...EMPTY_SCROLL };
  const record = value as Record<string, unknown>;
  return {
    sidebar: isNonNegativeNumber(record.sidebar) ? record.sidebar : 0,
    list: isNonNegativeNumber(record.list) ? record.list : 0,
    reader: isNonNegativeNumber(record.reader) ? record.reader : 0,
  };
}

/** Parses a raw snapshot string; invalid input yields null. */
export function parseSnapshot(raw: string | null): UiSnapshot | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const selection = parseSelection(record.selection);
  if (!selection) return null;
  const threadId =
    typeof record.threadId === "number" &&
    Number.isInteger(record.threadId) &&
    record.threadId > 0
      ? record.threadId
      : null;
  return {
    selection,
    threadId,
    scroll: parseScroll(record.scroll),
    savedAt: isNonNegativeNumber(record.savedAt) ? record.savedAt : 0,
  };
}

export function loadSnapshot(): UiSnapshot | null {
  try {
    return parseSnapshot(sessionStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

export function saveSnapshot(snapshot: UiSnapshot): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Private mode or a full quota: restoring is a convenience, never a
    // correctness requirement.
  }
}

/** Maps the scrollable element's class name to its snapshot slot. */
export function scrollSlotFor(className: string): keyof ScrollPositions | null {
  if (className.includes("thread-list")) return "list";
  if (className.includes("reader-scroll")) return "reader";
  if (className.includes("sidebar-scroll")) return "sidebar";
  return null;
}
