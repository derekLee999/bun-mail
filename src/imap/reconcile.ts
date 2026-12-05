import type { ImapFlow } from "imapflow";
import type { MailboxRole } from "../../shared/types.ts";
import {
  getMailboxState,
  getMessageRow,
  listMessageFlagRows,
  recomputeThread,
  removeMessageRows,
  updateMessageFlags,
  upsertMailboxState,
} from "../db/repo.ts";
import { log } from "../util.ts";
import { ingestMessage, type IngestInput } from "./sync.ts";

/**
 * Reconciles what the local index believes about one folder with what the
 * server holds.
 *
 * Header sync only stores flags for the messages it fetches, and IDLE only
 * reports changes while the connection is open. Mail read or starred on a
 * phone, or while the app was closed, would otherwise stay wrong here forever,
 * which is what makes the unread counts and the Dock badge drift. The same
 * goes for messages deleted elsewhere, and for ones that arrived without the
 * incremental sync noticing.
 */
export interface ReconcileResult {
  /** Messages whose read/starred/answered state was corrected. */
  changed: number;
  /** Messages dropped because the server no longer has them. */
  removed: number;
  /** Messages the server holds inside the stored range but the index lacks. */
  added: number;
  /** Threads touched by a change, so the UI can refresh them. */
  threadIds: number[];
  /** True when the folder's UIDs were listed to find expunged messages. */
  expungesChecked: boolean;
  /** Set when there was nothing to reconcile against. */
  skipped?: "no-state" | "uid-validity";
}

/**
 * A folder the server says holds more messages than this is not checked for
 * expunged ones: listing every UID it holds is a lot of work to repeat every
 * few minutes. Its flags are still reconciled.
 */
const EXPUNGE_CHECK_LIMIT = 5_000;
const UID_BATCH = 500;

function modSeq(value: unknown): number {
  const number = typeof value === "bigint" ? Number(value) : Number(value ?? 0);
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0;
}

/**
 * `flags: false` skips the flag comparison and only brings the folder's
 * message set in line: one cheap `SEARCH ALL`, which finds messages that were
 * expunged and ones the index is missing. The flags of every stored message
 * are the expensive part, so callers run that less often.
 */
export async function reconcileMailboxFlags(
  context: { accountId: string; client: ImapFlow; role: MailboxRole },
  path: string,
  options: { flags?: boolean } = {},
): Promise<ReconcileResult> {
  const { client, accountId, role } = context;
  const checkFlags = options.flags !== false;
  const result: ReconcileResult = {
    changed: 0,
    removed: 0,
    added: 0,
    threadIds: [],
    expungesChecked: false,
  };
  const state = getMailboxState(accountId, path);
  if (!state) return { ...result, skipped: "no-state" };

  const lock = await client.getMailboxLock(path);
  try {
    const mailbox = client.mailbox;
    if (!mailbox) return result;
    const uidValidity = Number(mailbox.uidValidity ?? 0);
    if (uidValidity !== Number(state.uid_validity)) {
      // The folder was rebuilt on the server: the next sync drops the old
      // rows, and their UIDs mean nothing until then.
      return { ...result, skipped: "uid-validity" };
    }

    const local = new Map(
      listMessageFlagRows(accountId, path, uidValidity).map((row) => [
        Number(row.uid),
        row,
      ]),
    );
    const serverModSeq = modSeq(mailbox.highestModseq);
    if (!local.size) {
      storeModSeq(accountId, path, state, serverModSeq);
      return result;
    }

    // CONDSTORE (RFC 7162) lets the server answer with only the messages whose
    // flags changed since the last reconciliation. Without it the flags of the
    // stored messages are fetched in batches.
    const delta =
      !mailbox.noModseq &&
      client.capabilities.has("CONDSTORE") &&
      Number(state.highest_mod_seq) > 0;
    // Messages expunged elsewhere stay in the index until something notices.
    // Listing the UIDs a small folder still holds is one cheap command, and it
    // works with or without CONDSTORE.
    const checkExpunged = Number(mailbox.exists ?? 0) <= EXPUNGE_CHECK_LIMIT;
    result.expungesChecked = checkExpunged;

    let present: Set<number> | null = null;
    if (checkExpunged) {
      const found = await client.search({ all: true }, { uid: true });
      if (Array.isArray(found)) {
        present = new Set(found.map(Number).filter((uid) => Number.isFinite(uid)));
      }
    }

    const threads = new Set<number>();
    const apply = (uid: number, flags: Set<string> | undefined) => {
      const row = local.get(uid);
      if (!row || !flags) return;
      const isUnread = !flags.has("\\Seen");
      const isStarred = flags.has("\\Flagged");
      const isAnswered = flags.has("\\Answered");
      if (
        Boolean(row.is_unread) === isUnread &&
        Boolean(row.is_starred) === isStarred &&
        Boolean(row.is_answered) === isAnswered
      ) {
        return;
      }
      updateMessageFlags(row.id, { isUnread, isStarred, isAnswered });
      threads.add(row.thread_id);
      result.changed += 1;
    };

    if (!checkFlags) {
      // Nothing to compare; the message set below is still brought in line.
    } else if (delta) {
      for await (const message of client.fetch(
        "1:*",
        { uid: true, flags: true },
        { uid: true, changedSince: Number(state.highest_mod_seq) },
      )) {
        apply(Number(message.uid), message.flags);
      }
    } else {
      const uids = [...local.keys()];
      for (let index = 0; index < uids.length; index += UID_BATCH) {
        const batch = uids.slice(index, index + UID_BATCH);
        for await (const message of client.fetch(
          batch,
          { uid: true, flags: true },
          { uid: true },
        )) {
          apply(Number(message.uid), message.flags);
        }
      }
    }

    if (present) {
      // Only the server's own UID list can prove that a stored message is
      // gone. A server that momentarily reports nothing must not wipe the
      // folder, so an empty answer for a folder that says it has mail is
      // ignored.
      const exists = Number(mailbox.exists ?? 0);
      if (!(exists > 0 && present.size === 0)) {
        const gone: number[] = [];
        for (const [uid, row] of local) {
          if (present.has(uid)) continue;
          gone.push(row.id);
          threads.add(row.thread_id);
        }
        if (gone.length) result.removed = removeMessageRows(gone);

        // A message the server holds but the index lacks, inside the range
        // that is stored: it arrived or was moved in without the incremental
        // sync noticing (a server whose UIDNEXT lags behind the UIDs it hands
        // out, a move that left the folder's count unchanged, an append that
        // raced the fetch). Anything below that range belongs to the part of
        // a large folder that was never synced and stays out. A folder whose
        // first sync covered everything has no such part; for one synced
        // before the range was recorded, the oldest stored UID is the best
        // guess.
        const windowStart = Number(state.window_start ?? 0);
        let oldest = Number.POSITIVE_INFINITY;
        for (const uid of local.keys()) oldest = Math.min(oldest, uid);
        const floor = windowStart > 0 ? Math.min(windowStart, oldest) : oldest;
        const missing = [...present]
          .filter((uid) => uid >= floor && !local.has(uid))
          .sort((left, right) => left - right);
        for (let index = 0; index < missing.length; index += UID_BATCH) {
          const batch = missing.slice(index, index + UID_BATCH);
          for await (const message of client.fetch(
            batch,
            {
              uid: true,
              envelope: true,
              flags: true,
              internalDate: true,
              size: true,
              headers: ["message-id", "references", "in-reply-to"],
              bodyStructure: true,
            },
            { uid: true },
          )) {
            const id = ingestMessage({
              accountId,
              mailboxPath: path,
              role,
              uidValidity,
              msg: message as unknown as IngestInput["msg"],
            });
            const row = getMessageRow(id);
            if (row) threads.add(row.thread_id);
            result.added += 1;
          }
        }
      }
    }

    storeModSeq(accountId, path, state, serverModSeq);
    // The list rows and the unread counts are per conversation, so a flag
    // change on one message has to be rolled up to its thread.
    for (const threadId of threads) recomputeThread(threadId);
    result.threadIds = [...threads];
    if (result.changed || result.removed || result.added) {
      log(
        "imap",
        `reconciled ${path}: ${result.changed} flag change(s), ${result.removed} removed, ${result.added} added`,
      );
    }
    return result;
  } finally {
    lock.release();
  }
}

/** Remembers the folder's HIGHESTMODSEQ so the next run can ask for a delta. */
function storeModSeq(
  accountId: string,
  path: string,
  state: NonNullable<ReturnType<typeof getMailboxState>>,
  highestModSeq: number,
): void {
  if (!highestModSeq || highestModSeq === Number(state.highest_mod_seq)) return;
  upsertMailboxState({
    accountId,
    path,
    uidValidity: Number(state.uid_validity),
    uidNext: Number(state.uid_next),
    windowStart: Number(state.window_start ?? 0),
    highestModSeq,
    existsCount: Number(state.exists_count),
    lastSyncedAt: state.last_synced_at ?? new Date().toISOString(),
  });
}
