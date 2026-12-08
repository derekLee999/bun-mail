// Pure rules shared by the reader toolbar, the list batch bar and the row
// context menu: which copies of a conversation a move touches, which folders
// it may target, and what a batch request looks like.

import type {
  BatchThreadResult,
  Mailbox,
  MailboxRole,
  ThreadAction,
} from "@shared/types";
import i18next from "i18next";
import type { Selection } from "../types.ts";
import { noticeText } from "./errors.ts";

/**
 * `sources` for a move: which copies of a conversation leave their folder.
 *
 * A folder view only ever holds that folder's copies, so the move is limited
 * to them and the conversation disappears from the list. Search, Sent and
 * flagged views mix folders, so every copy moves (the server skips drafts).
 */
export function moveSources(selection: Selection, query: string): string[] | undefined {
  if (query.trim()) return undefined;
  if (selection.kind === "mailbox") return [selection.path];
  if (selection.kind === "unified" || selection.kind === "account") return ["inbox"];
  return undefined;
}

const ROLE_ORDER: MailboxRole[] = [
  "inbox",
  "sent",
  "archive",
  "spam",
  "trash",
  "custom",
  "all",
];

/**
 * Folders "Move to…" offers for one account: everything except Drafts (a move
 * there would turn a conversation into a draft) and the folders the messages
 * already sit in.
 */
export function moveFolderOptions(
  mailboxes: readonly Mailbox[],
  accountId: string,
  exclude: Iterable<string> = [],
): Mailbox[] {
  const skip = new Set(exclude);
  return mailboxes
    .filter(
      (box) =>
        box.accountId === accountId && box.role !== "drafts" && !skip.has(box.path),
    )
    .sort((a, b) => {
      const rank = ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role);
      return rank !== 0 ? rank : a.name.localeCompare(b.name);
    });
}

/**
 * The folder(s) of one account the open view shows, so a move cannot target
 * the place the mail already is. Search / Sent / flagged views show no single
 * folder, so nothing is excluded there.
 */
export function viewFolderPaths(
  mailboxes: readonly Mailbox[],
  accountId: string,
  selection: Selection,
  query: string,
): string[] {
  if (query.trim()) return [];
  if (selection.kind === "mailbox") {
    return selection.accountId === accountId ? [selection.path] : [];
  }
  if (selection.kind === "unified" || selection.kind === "account") {
    return mailboxes
      .filter((box) => box.accountId === accountId && box.role === "inbox")
      .map((box) => box.path);
  }
  return [];
}

/** What the list offers on a row or a selection. */
export type ListAction =
  | "archive"
  | "move"
  | "spam"
  | "notspam"
  | "restore"
  | "read"
  | "unread"
  | "star"
  | "delete";

/**
 * The batch request behind one list action. `null` means the action cannot
 * run as given (a move without a folder), so the caller does nothing.
 */
export function listActionRequest(
  action: ListAction,
  options: { trashMode?: boolean; target?: string } = {},
): { action: ThreadAction; target?: string } | null {
  switch (action) {
    case "archive":
      return { action: "archive" };
    case "move":
      return options.target ? { action: "move", target: options.target } : null;
    case "spam":
      return { action: "spam" };
    case "notspam":
      return { action: "notspam" };
    case "restore":
      return { action: "inbox" };
    case "read":
      return { action: "read" };
    case "unread":
      return { action: "unread" };
    case "star":
      return { action: "star" };
    case "delete":
      // In Trash the messages are already deleted; removing them is permanent.
      return { action: options.trashMode ? "delete" : "trash" };
  }
}

export interface BatchSummary {
  ok: number;
  failed: number;
  firstError?: string;
}

/** How many conversations of a batch request changed, and the first failure. */
export function batchSummary(results: readonly BatchThreadResult[]): BatchSummary {
  let ok = 0;
  let failed = 0;
  let firstError: string | undefined;
  for (const result of results) {
    if (result.ok) {
      ok += 1;
      continue;
    }
    failed += 1;
    if (firstError === undefined) {
      firstError = noticeText(result.error) ?? i18next.t("list.batch.unknownError");
    }
  }
  return { ok, failed, firstError };
}

/** The one toast a batch request shows. */
export function batchToast(summary: BatchSummary): string {
  if (summary.failed > 0) {
    return i18next.t("list.batch.failed", { count: summary.failed, error: summary.firstError });
  }
  return i18next.t("list.batch.done", { count: summary.ok });
}
