import {
  getAccountRow,
  getMailboxRow,
  listAccountRows,
  listMailboxRows,
  markMailboxMessagesRead,
} from "../db/repo.ts";
import { errorMessage, log } from "../util.ts";
import type { AccountManager } from "./manager.ts";

/**
 * "Mark all read" exists only for the inbox (one account's or the unified
 * one) and for the spam folder. Every other folder keeps its unread mail.
 */
const READ_ALL_ROLES = new Set(["inbox", "spam"]);

export interface MarkAllReadInput {
  /** Omitted for the unified inbox. */
  accountId?: string;
  /** Omitted to mean that account's inbox. */
  path?: string;
}

export interface MarkAllReadResult {
  /** How many messages were marked read across every folder reached. */
  updated: number;
  /** Folders that could not be reached; the others still ran. */
  failures: Array<{ accountId: string; path: string; error: string }>;
}

/** The request itself is wrong, so nothing ran. */
export class MarkAllReadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "MarkAllReadError";
  }
}

/**
 * Mark a whole scope read.
 *
 * Without an account id this is the unified inbox: every account's inbox and
 * nothing else. An account id without a path is that account's inbox; account
 * id and path is one inbox or spam folder.
 *
 * One account that cannot be reached must not stop the others, so each folder
 * is reported on its own. `onLocalChange` is called for accounts that have no
 * IMAP connection and were only updated in the local index.
 */
export async function markAllRead(
  manager: Pick<AccountManager, "markMailboxRead">,
  input: MarkAllReadInput,
  onLocalChange?: (accountId: string) => void,
): Promise<MarkAllReadResult> {
  const accountId = input.accountId ?? "";
  const path = input.path ?? "";
  if (!accountId && path) throw new MarkAllReadError("缺少账号", 400);

  const targets: Array<{ accountId: string; path: string }> = [];
  if (accountId && path) {
    const box = getMailboxRow(accountId, path);
    if (!box) throw new MarkAllReadError("文件夹不存在", 404);
    if (!READ_ALL_ROLES.has(box.role)) {
      throw new MarkAllReadError("只有收件箱和垃圾邮件箱可以全部标为已读", 400);
    }
    targets.push({ accountId, path });
  } else {
    const accounts = accountId ? [getAccountRow(accountId)] : listAccountRows();
    if (accountId && !accounts[0]) throw new MarkAllReadError("账号不存在", 404);
    for (const account of accounts) {
      if (!account) continue;
      for (const box of listMailboxRows(account.id)) {
        if (box.role === "inbox") targets.push({ accountId: account.id, path: box.path });
      }
    }
  }

  let updated = 0;
  const failures: MarkAllReadResult["failures"] = [];
  for (const target of targets) {
    const account = getAccountRow(target.accountId);
    if (!account) continue;
    try {
      if (account.disabled) {
        // A disabled account never connects, so there is no server flag to
        // store: its local index is all that can change.
        const changed = markMailboxMessagesRead(target.accountId, target.path);
        if (changed > 0) onLocalChange?.(target.accountId);
        updated += changed;
      } else {
        updated += await manager.markMailboxRead(target.accountId, target.path);
      }
    } catch (error) {
      const message = errorMessage(error);
      failures.push({ ...target, error: message });
      log("api", `mark all read failed for ${account.email} ${target.path}: ${message}`);
    }
  }
  return { updated, failures };
}
