import { NO_SUBJECT_SENTINEL } from "../../shared/types.ts";
import type { ImapFlow } from "imapflow";
import type { ListResponse, MessageStructureObject } from "imapflow";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { MailboxRole, Participant } from "../../shared/types.ts";
import { ATTACHMENTS_DIR } from "../config.ts";
import { enrichOtpWithAi } from "../otp.ts";
import { getDb } from "../db/index.ts";
import {
  addAttachment,
  addThreadRef,
  createThread,
  deleteDraftsByServerMessageId,
  deleteFromIndex,
  deleteMessageRow,
  deleteMessagesForMailbox,
  findThreadByRef,
  getMailboxState,
  getMessageBody,
  getMessageByUid,
  getMessageRow,
  indexMessage,
  listAttachments,
  listMessageUids,
  messageExists,
  recomputeThread,
  saveMessageBody,
  updateMessageAttachmentFlag,
  updateMessageSnippet,
  upsertMailboxState,
  upsertMessage,
  type MessageRow,
} from "../db/repo.ts";
import { parseMessage } from "../mime/parse.ts";
import { extractPreview } from "../mime/preview.ts";
import { AppError } from "../errors.ts";
import { attachmentParts, flattenStructure } from "./structure.ts";
import {
  errorMessage,
  log,
  makeSnippet,
  parseAddressList,
  parseReferences,
  safeFilename,
  toIso,
} from "../util.ts";

export interface MailboxDescriptor {
  path: string;
  name: string;
  role: MailboxRole;
  delimiter: string;
  specialUse?: string;
  subscribed: boolean;
}

const ROLE_BY_SPECIAL_USE: Record<string, MailboxRole> = {
  "\\inbox": "inbox",
  "\\sent": "sent",
  "\\drafts": "drafts",
  "\\trash": "trash",
  "\\junk": "spam",
  "\\spam": "spam",
  "\\archive": "archive",
  "\\all": "all",
  "\\flagged": "custom",
};

export function mailboxRole(path: string, specialUse?: string): MailboxRole {
  const su = (specialUse ?? "").toLowerCase();
  if (su && ROLE_BY_SPECIAL_USE[su]) return ROLE_BY_SPECIAL_USE[su];
  if (path.toUpperCase() === "INBOX") return "inbox";

  const name = path.toLowerCase();
  if (/(^|[/.])(sent|sent mail|sent messages|sent items|已发送|已发送邮件)$/.test(name)) return "sent";
  if (/(^|[/.])(drafts|草稿|草稿箱)$/.test(name)) return "drafts";
  if (/(^|[/.])(trash|deleted|deleted messages|deleted items|bin|已删除|已删除邮件|废件箱)$/.test(name)) return "trash";
  if (/(^|[/.])(junk|spam|junk email|垃圾邮件|垃圾箱)$/.test(name)) return "spam";
  if (/(^|[/.])(archive|archives|归档|归档邮件)$/.test(name)) return "archive";
  if (/(^|[/.])(all mail|所有邮件)$/.test(name)) return "all";
  return "custom";
}

export function toMailboxDescriptors(list: ListResponse[]): MailboxDescriptor[] {
  return list
    .filter((item) => !item.flags?.has("\\Noselect") && !item.flags?.has("\\NonExistent"))
    .map((item) => ({
      path: item.path,
      name: item.name || item.path,
      role: mailboxRole(item.path, item.specialUse),
      delimiter: item.delimiter || "/",
      specialUse: item.specialUse,
      subscribed: item.subscribed !== false,
    }))
    .sort((a, b) => roleRank(a.role) - roleRank(b.role) || a.path.localeCompare(b.path));
}

function roleRank(role: MailboxRole): number {
  switch (role) {
    case "inbox":
      return 0;
    case "sent":
      return 1;
    case "drafts":
      return 2;
    case "archive":
      return 3;
    case "spam":
      return 4;
    case "trash":
      return 5;
    case "all":
      return 6;
    default:
      return 10;
  }
}

/**
 * IMAP response codes such as UIDNEXT are optional; some servers omit them for
 * empty or special folders. Never pass a non-finite value to SQLite, where it
 * becomes NULL and violates the mailbox_state NOT NULL constraints.
 */
function safeNonNegativeInt(value: unknown, fallback = 0): number {
  const number = typeof value === "bigint" ? Number(value) : Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : fallback;
}

export interface SyncContext {
  accountId: string;
  client: ImapFlow;
  role: MailboxRole;
}

export interface SyncOptions {
  limit?: number;
  onProgress?: (scanned: number) => void;
}

export interface SyncResult {
  added: number;
  scanned: number;
  uidValidity: number;
  uidNext: number;
  limitHit: boolean;
}

function parseHeaderBlock(buffer?: Buffer): Record<string, string> {
  if (!buffer) return {};
  const out: Record<string, string> = {};
  let current = "";
  for (const rawLine of buffer.toString("utf8").split(/\r?\n/)) {
    if (!rawLine) {
      current = "";
      continue;
    }
    if (/^[ \t]/.test(rawLine) && current) {
      out[current] = `${out[current]} ${rawLine.trim()}`;
      continue;
    }
    const colon = rawLine.indexOf(":");
    if (colon <= 0) continue;
    current = rawLine.slice(0, colon).trim().toLowerCase();
    out[current] = rawLine.slice(colon + 1).trim();
  }
  return out;
}

function resolveThread(
  accountId: string,
  refs: string[],
  subject: string,
  snippet: string,
  date: string,
): number {
  let threadId: number | null = null;
  for (const ref of [...refs].reverse()) {
    const found = findThreadByRef(accountId, ref);
    if (found) {
      threadId = found;
      break;
    }
  }
  if (!threadId) {
    threadId = createThread({ accountId, subject, snippet, date });
  }
  for (const ref of refs) addThreadRef(accountId, ref, threadId);
  return threadId;
}

export interface IngestInput {
  accountId: string;
  mailboxPath: string;
  role: MailboxRole;
  uidValidity: number;
  msg: {
    uid: number;
    size?: number;
    flags?: Set<string>;
    internalDate?: Date | string;
    envelope?: {
      date?: Date | string;
      subject?: string;
      messageId?: string;
      inReplyTo?: string;
      from?: Array<{ name?: string; address?: string }>;
      to?: Array<{ name?: string; address?: string }>;
      cc?: Array<{ name?: string; address?: string }>;
      replyTo?: Array<{ name?: string; address?: string }>;
    };
    headers?: Buffer;
    /** Parsed BODYSTRUCTURE; absent when the fetch did not ask for it. */
    bodyStructure?: MessageStructureObject;
  };
}

export function ingestMessage(input: IngestInput): number {
  const { accountId, mailboxPath, role, uidValidity, msg } = input;
  const headers = parseHeaderBlock(msg.headers);
  const envelope = msg.envelope ?? {};

  const messageId =
    (envelope.messageId ?? headers["message-id"] ?? "").trim() || null;
  const inReplyTo = (envelope.inReplyTo ?? headers["in-reply-to"] ?? "").trim() || null;
  const refs = parseReferences(headers["references"], inReplyTo ?? undefined, messageId ?? undefined);

  const subject = (envelope.subject ?? headers.subject ?? "").trim() || NO_SUBJECT_SENTINEL;
  const fromList = parseAddressList(envelope.from ?? headers.from);
  const from = fromList[0] ?? { address: "unknown", name: undefined };
  const to = parseAddressList(envelope.to ?? headers.to);
  const cc = parseAddressList(envelope.cc ?? headers.cc);
  // A reply must go where Reply-To says when the sender set one.
  const replyTo = parseAddressList(envelope.replyTo ?? headers["reply-to"]);

  const dateValue = msg.internalDate ?? envelope.date ?? new Date();
  const dateReceived = toIso(dateValue);
  const dateSent = envelope.date ? toIso(envelope.date) : null;
  const flags = msg.flags ?? new Set<string>();

  const threadId = resolveThread(accountId, refs, subject, "", dateReceived);

  // The structure says which leaves are body text and which are files, so the
  // list can show the attachment mark before the message is ever opened.
  const parts = msg.bodyStructure ? flattenStructure(msg.bodyStructure) : null;

  const id = upsertMessage({
    accountId,
    mailboxPath,
    role,
    uid: Number(msg.uid),
    uidValidity,
    messageId,
    inReplyTo,
    references: refs,
    threadId,
    subject,
    fromName: from.name ?? null,
    fromAddress: from.address ?? null,
    to,
    cc,
    replyTo,
    replyToChecked: true,
    dateSent,
    dateReceived,
    sortDate: dateReceived,
    snippet: "",
    size: Number(msg.size ?? 0),
    hasAttachment: parts ? attachmentParts(parts).length > 0 : false,
    isUnread: !flags.has("\\Seen"),
    isStarred: flags.has("\\Flagged"),
    isAnswered: flags.has("\\Answered"),
    isDraft: role === "drafts" || flags.has("\\Draft"),
    inInbox: role === "inbox",
    isSent: role === "sent",
    isTrash: role === "trash",
    isSpam: role === "spam",
    bodyState: 0,
    structureJson: parts ? JSON.stringify(parts) : null,
    createdAt: new Date().toISOString(),
  });

  indexMessage(id);
  // The rules read the snippet above; a model gets a say only when they read
  // nothing and the body turns up later.
  void enrichOtpWithAi(id).catch(() => {});
  recomputeThread(threadId);
  return id;
}

/**
 * Drafts are special: IMAP has no in-place update, so every save appends a
 * new UID and deletes the previous one. Remove local rows whose UID is no
 * longer on the server, otherwise the Drafts list accumulates ghost entries
 * that can never load a body.
 */
async function reconcileDraftMailbox(
  context: SyncContext,
  path: string,
  uidValidity: number,
  expectedCount: number,
): Promise<void> {
  const { client, accountId } = context;
  if (typeof client.search !== "function") return;

  let serverUids: number[];
  try {
    const found = await client.search({ all: true }, { uid: true });
    if (Array.isArray(found)) {
      serverUids = found
        .map((uid) => Number(uid))
        .filter((uid) => Number.isFinite(uid) && uid > 0);
    } else if (found === false && expectedCount === 0) {
      serverUids = [];
    } else {
      return;
    }
  } catch (error) {
    log("imap", `reconcile drafts ${path} failed: ${errorMessage(error)}`);
    return;
  }

  // A transient empty SEARCH result must not wipe a non-empty Drafts folder.
  if (expectedCount > 0 && serverUids.length === 0) {
    log("imap", `skip draft reconcile for ${path}: server reported ${expectedCount} messages but no UIDs`);
    return;
  }

  const present = new Set(serverUids);
  for (const uid of listMessageUids(accountId, path, uidValidity)) {
    if (present.has(uid)) continue;
    const row = getMessageByUid(accountId, path, uidValidity, uid);
    if (!row) continue;
    deleteMessageRow(row.id);
    deleteFromIndex(row.id);
    deleteDraftsByServerMessageId(row.id);
    recomputeThread(row.thread_id);
    log("imap", `removed stale draft ${row.id} (uid ${uid}) from ${path}`);
  }
}

export async function syncMailbox(
  context: SyncContext,
  path: string,
  options: SyncOptions = {},
): Promise<SyncResult> {
  const { client, accountId, role } = context;
  const lock = await client.getMailboxLock(path);
  try {
    const mailbox = client.mailbox;
    if (!mailbox) throw new AppError("imap.mailbox_open_failed", { path }, 500);

    const uidValidity = safeNonNegativeInt(mailbox.uidValidity);
    const serverUidNext = safeNonNegativeInt(mailbox.uidNext);
    const highestModSeq = safeNonNegativeInt(mailbox.highestModseq);
    // COUNT from SELECT; if a server omits it, treat the folder as empty
    // rather than binding undefined/NULL.
    const existsCount = safeNonNegativeInt(mailbox.exists);
    const isDrafts = role === "drafts";
    let state = getMailboxState(accountId, path);
    if (state && Number(state.uid_validity) !== uidValidity) {
      deleteMessagesForMailbox(accountId, path);
      state = null;
    }

    // Drafts are small and are replaced by UID on every save; scan the whole
    // folder so deleted/replaced copies can be reconciled reliably.
    //
    // A first sync of a folder that already holds more mail than the limit
    // starts at the newest messages. Fetching `1:*` and stopping at the limit
    // would fill the list with the oldest mail and leave the newest one for
    // later syncs. UIDs are not contiguous (expunged mail leaves gaps), so the
    // window can return fewer than `limit` messages; `max(1, ...)` keeps the
    // range valid for folders that fit in the limit, and a server that omits
    // UIDNEXT leaves nothing to anchor the window to, so it keeps `1:*`.
    const syncLimit = options.limit && options.limit > 0 ? options.limit : 0;
    const firstSyncStart =
      !isDrafts && !state && syncLimit > 0 && serverUidNext > 0
        ? Math.max(1, serverUidNext - syncLimit)
        : 0;
    const startUid = isDrafts ? 0 : state ? safeNonNegativeInt(state.uid_next) : firstSyncStart;
    const empty = existsCount === 0;
    // The lowest UID this folder's messages can come from. A first sync that
    // fitted in the limit covers everything; one that started at a window only
    // covers from there. The reconciliation needs to know which, to tell a
    // message that was missed from the part that was never synced.
    const windowStart = state
      ? safeNonNegativeInt(state.window_start)
      : isDrafts || firstSyncStart <= 0
        ? 1
        : firstSyncStart;

    if (empty && !state) {
      if (isDrafts) {
        await reconcileDraftMailbox(context, path, uidValidity, existsCount);
      }
      // Without a server UIDNEXT, the first possible UID is a safe placeholder.
      // It lets the next open reuse the cached state instead of re-scanning.
      const nextUid = serverUidNext > 0 ? serverUidNext : 1;
      upsertMailboxState({
        accountId,
        path,
        uidValidity,
        uidNext: nextUid,
        windowStart,
        highestModSeq,
        existsCount,
        lastSyncedAt: new Date().toISOString(),
      });
      return { added: 0, scanned: 0, uidValidity, uidNext: nextUid, limitHit: false };
    }

    // The stored cursor is the floor. A server that omits UIDNEXT reports 0,
    // and one whose UIDNEXT lags behind the highest UID it handed out must
    // not pull the cursor backwards either, or every later sync re-fetches
    // the folder. Within one UIDVALIDITY a UID never decreases.
    if (
      !isDrafts &&
      !empty &&
      startUid > 0 &&
      startUid >= serverUidNext &&
      state?.exists_count === existsCount
    ) {
      const nextUid = Math.max(serverUidNext, startUid);
      upsertMailboxState({
        accountId,
        path,
        uidValidity,
        uidNext: nextUid,
        windowStart,
        highestModSeq,
        existsCount,
        lastSyncedAt: new Date().toISOString(),
      });
      return { added: 0, scanned: 0, uidValidity, uidNext: nextUid, limitHit: false };
    }

    const range = startUid > 0 ? `${startUid}:*` : "1:*";
    let scanned = 0;
    let added = 0;
    let lastUid = 0;
    let limitHit = false;
    const batchSize = 200;
    let batch: Array<IngestInput["msg"]> = [];

    const flushBatch = () => {
      if (!batch.length) return;
      const pending = batch;
      batch = [];
      getDb().transaction(() => {
        for (const pendingMessage of pending) {
          // A message that is already stored is refreshed in place; only a
          // row that was not there yet is new mail. Counting fetched messages
          // instead made every re-fetch look like new mail.
          if (!messageExists(accountId, path, uidValidity, Number(pendingMessage.uid))) {
            added += 1;
          }
          ingestMessage({
            accountId,
            mailboxPath: path,
            role,
            uidValidity,
            msg: pendingMessage,
          });
        }
      })();
    };

    for await (const msg of client.fetch(
      range,
      {
        uid: true,
        envelope: true,
        flags: true,
        internalDate: true,
        size: true,
        // References has no ENVELOPE field; Reply-To does, so it is not
        // fetched again here.
        headers: ["message-id", "references", "in-reply-to"],
        // Metadata only: it tells the body text apart from the attachments,
        // so neither has to be downloaded to know which is which.
        bodyStructure: true,
      },
      { uid: true },
    )) {
      lastUid = Math.max(lastUid, Number(msg.uid));
      batch.push(msg as unknown as IngestInput["msg"]);
      scanned += 1;
      if (batch.length >= batchSize) flushBatch();
      options.onProgress?.(scanned);
      if (options.limit && scanned >= options.limit) {
        limitHit = true;
        break;
      }
    }
    flushBatch();

    if (isDrafts) {
      await reconcileDraftMailbox(context, path, uidValidity, existsCount);
    }

    // A limited sync continues right after the last UID it saw. Otherwise the
    // cursor moves to UIDNEXT, but never behind a UID the folder handed out
    // or behind where the last sync stood (see the floor above).
    const nextUid = limitHit
      ? lastUid + 1
      : Math.max(serverUidNext, lastUid + 1, startUid, 1);
    upsertMailboxState({
      accountId,
      path,
      uidValidity,
      uidNext: nextUid,
      windowStart,
      highestModSeq,
      existsCount,
      lastSyncedAt: new Date().toISOString(),
    });

    return { added, scanned, uidValidity, uidNext: nextUid, limitHit };
  } finally {
    lock.release();
  }
}

/**
 * Reads a message's Reply-To header from the server. Header sync only keeps
 * it for mail it fetches, so mail stored earlier has none until it is asked
 * for here; replying must not silently fall back to From for those.
 */
export async function fetchReplyTo(
  client: ImapFlow,
  row: MessageRow,
): Promise<Participant[]> {
  const message = await client.fetchOne(
    row.uid,
    { uid: true, headers: ["reply-to"] },
    { uid: true },
  );
  const headers = parseHeaderBlock(message ? message.headers : undefined);
  return parseAddressList(headers["reply-to"]);
}

/**
 * The parts tried for a list preview, best first. Part "1" covers most
 * text/plain and text/html messages. "1.1" is the common text/plain leaf
 * inside multipart/alternative. "TEXT" is the last resort.
 */
const PREVIEW_PARTS = ["1", "1.1", "TEXT"];
/** Bytes asked for per part; a preview never needs more. */
const PREVIEW_LENGTH = 1_600;
/**
 * UIDs per FETCH. A command line stays well below the 1000 octets every
 * server has to accept, even with ten-digit UIDs.
 */
const PREVIEW_BATCH = 50;

const previewQuery = (key: string) => ({
  bodyParts: [{ key, start: 0, maxLength: PREVIEW_LENGTH }],
});

export async function fetchPreview(
  client: ImapFlow,
  row: MessageRow,
): Promise<string> {
  const previews = await fetchPreviews(client, [row]);
  return previews.get(row.id) ?? "";
}

/**
 * Reads the list previews of several messages of one mailbox.
 *
 * Asking for one message at a time costs up to three round trips per message,
 * so a list of 80 costs up to 240. Asking for the same part of many messages
 * at once costs one round trip per part whatever the number of messages, and
 * a message only moves on to the next part when the previous one gave nothing.
 *
 * Returns the preview per message id; messages without usable text are absent.
 */
export async function fetchPreviews(
  client: ImapFlow,
  rows: MessageRow[],
): Promise<Map<number, string>> {
  const previews = new Map<number, string>();
  let pending = rows;
  for (const key of PREVIEW_PARTS) {
    if (!pending.length) break;
    const parts = await fetchPartialParts(client, pending, key);
    const next: MessageRow[] = [];
    for (const row of pending) {
      const part = parts.get(row.uid);
      const preview = part ? extractPreview(part) : "";
      if (preview) previews.set(row.id, preview);
      else next.push(row);
    }
    pending = next;
  }
  return previews;
}

/** Fetches one part of many messages, chunked; returns the bytes per UID. */
async function fetchPartialParts(
  client: ImapFlow,
  rows: MessageRow[],
  key: string,
): Promise<Map<number, Buffer>> {
  const parts = new Map<number, Buffer>();
  const query = previewQuery(key);
  // imapflow answers with the section name in lower case ("text" for TEXT),
  // whatever case the request used.
  const answered = key.toLowerCase();
  for (let index = 0; index < rows.length; index += PREVIEW_BATCH) {
    const batch = rows.slice(index, index + PREVIEW_BATCH);
    try {
      const messages = await client.fetchAll(
        batch.map((row) => row.uid),
        query,
        { uid: true },
      );
      for (const message of messages) {
        // A part the message does not have comes back as NIL, which is false here.
        const part = message.bodyParts?.get(answered);
        if (message.uid && part) parts.set(message.uid, part);
      }
    } catch (error) {
      // A server that refuses the part for one message fails the whole
      // command. Asking one message at a time then loses only that message.
      log(
        "imap",
        `preview batch (${key}, ${batch.length} messages) failed: ${errorMessage(error)}`,
      );
      for (const row of batch) {
        try {
          const message = await client.fetchOne(row.uid, query, { uid: true });
          const part = message ? message.bodyParts?.get(answered) : undefined;
          if (part) parts.set(row.uid, part);
        } catch {
          // the part does not exist for this message; the next part is tried
        }
      }
    }
  }
  return parts;
}

export async function fetchAndStoreBody(
  accountId: string,
  client: ImapFlow,
  row: MessageRow,
): Promise<{ html: string | null; text: string | null }> {
  const cached = getMessageBody(row.id);
  if (cached) return cached;

  const message = await client.fetchOne(row.uid, { source: true }, { uid: true });
  if (!message || !message.source) {
    throw new AppError("message.missing_on_server", undefined, 500);
  }

  const parsed = await parseMessage(message.source);
  saveMessageBody(row.id, {
    html: parsed.html,
    text: parsed.text,
    headers: parsed.headers,
  });
  updateMessageSnippet(row.id, makeSnippet(parsed.text, parsed.html));

  if (parsed.attachments.length) {
    const dir = join(ATTACHMENTS_DIR, accountId, String(row.id));
    mkdirSync(dir, { recursive: true });
    const existing = listAttachments(row.id);
    for (const [index, att] of parsed.attachments.entries()) {
      if (existing.length > 0) break;
      const filename = `${index + 1}-${safeFilename(att.filename)}`;
      const localPath = join(dir, filename);
      await Bun.write(localPath, att.content);
      addAttachment({
        messageId: row.id,
        partId: String(index + 1),
        filename: att.filename,
        mimeType: att.mimeType,
        size: att.size,
        contentId: att.contentId ?? null,
        isInline: att.isInline,
        localPath,
      });
    }
    updateMessageAttachmentFlag(row.id, true);
  }

  indexMessage(row.id);
  void enrichOtpWithAi(row.id).catch(() => {});
  recomputeThread(row.thread_id);
  return { html: parsed.html, text: parsed.text };
}