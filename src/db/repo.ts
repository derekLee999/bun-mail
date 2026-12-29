import { getDb } from "./index.ts";
import type { MailboxRole, OutgoingAttachment, ThreadQuery } from "../../shared/types.ts";
import { detectOtp, otpFingerprint } from "../../shared/otp.ts";
import { stripHtml } from "../util.ts";

export interface AccountRow {
  id: string;
  email: string;
  display_name: string;
  sender_name: string;
  provider: string;
  servers_json: string;
  color: string;
  avatar: string;
  sort_order: number;
  disabled: number;
  created_at: string;
}

export interface MailboxRow {
  account_id: string;
  path: string;
  name: string;
  role: MailboxRole;
  delimiter: string;
  special_use: string | null;
  subscribed: number;
}

export interface MailboxStateRow {
  account_id: string;
  path: string;
  uid_validity: number;
  uid_next: number;
  /** Lowest UID the first sync covered: 1 = whole folder, 0 = not known. */
  window_start: number;
  highest_mod_seq: number;
  exists_count: number;
  last_synced_at: string | null;
}

export interface ThreadRow {
  id: number;
  account_id: string;
  subject: string;
  snippet: string;
  participants: string;
  last_date: string;
  message_count: number;
  has_unread: number;
  has_starred: number;
  has_attachment: number;
  in_inbox: number;
  has_sent: number;
  has_draft: number;
  is_trash: number;
  is_spam: number;
  created_at: string;
}

export interface ThreadWithAccount extends ThreadRow {
  account_email: string;
  account_color: string;
  account_provider: string;
  latest_message_id: number | null;
  /** One-time code of the newest message, when the detector found one. */
  otp_code: string | null;
  otp_confidence: number | null;
  otp_date: string | null;
}

/** Where the stored one-time code came from: the local rules or the model. */
export type OtpSource = "rule" | "ai";

export interface MessageRow {
  id: number;
  account_id: string;
  mailbox_path: string;
  role: string;
  uid: number;
  uid_validity: number;
  message_id: string | null;
  in_reply_to: string | null;
  references_json: string;
  thread_id: number;
  subject: string;
  from_name: string | null;
  from_address: string | null;
  to_json: string;
  cc_json: string;
  reply_to_json: string;
  reply_to_checked: number;
  date_sent: string | null;
  date_received: string;
  sort_date: string;
  snippet: string;
  size: number;
  has_attachment: number;
  is_unread: number;
  is_starred: number;
  is_answered: number;
  is_draft: number;
  in_inbox: number;
  is_sent: number;
  is_trash: number;
  is_spam: number;
  body_state: number;
  show_images: number;
  structure_json: string | null;
  otp_code: string | null;
  otp_confidence: number;
  otp_source: OtpSource | null;
  otp_fingerprint: string | null;
  created_at: string;
}

export interface AttachmentRow {
  id: number;
  message_id: number;
  part_id: string;
  filename: string;
  mime_type: string;
  size: number;
  content_id: string | null;
  is_inline: number;
  local_path: string | null;
}

// ---------------------------------------------------------------- accounts

export function listAccountRows(): AccountRow[] {
  return getDb().query("SELECT * FROM account ORDER BY sort_order, email").all() as AccountRow[];
}

export function getAccountRow(id: string): AccountRow | null {
  return (getDb().query("SELECT * FROM account WHERE id = ?").get(id) as AccountRow) ?? null;
}

export function insertAccount(row: {
  id: string;
  email: string;
  display_name: string;
  sender_name?: string;
  provider: string;
  servers_json?: string;
  color: string;
  avatar?: string;
  sort_order: number;
  created_at: string;
}): void {
  getDb()
    .query(
      `INSERT INTO account (id, email, display_name, sender_name, provider, servers_json, color, avatar, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id,
      row.email,
      row.display_name,
      row.sender_name ?? "",
      row.provider,
      row.servers_json ?? "{}",
      row.color,
      row.avatar ?? "",
      row.sort_order,
      row.created_at,
    );
}

export function updateAccountDisplayName(id: string, displayName: string): void {
  getDb().query("UPDATE account SET display_name = ? WHERE id = ?").run(displayName, id);
}

export function updateAccountSenderName(id: string, senderName: string): void {
  getDb().query("UPDATE account SET sender_name = ? WHERE id = ?").run(senderName, id);
}

export function updateAccountNames(
  id: string,
  displayName: string,
  senderName: string,
): void {
  getDb()
    .query("UPDATE account SET display_name = ?, sender_name = ? WHERE id = ?")
    .run(displayName, senderName, id);
}

export function updateAccountAvatar(id: string, avatar: string): void {
  getDb().query("UPDATE account SET avatar = ? WHERE id = ?").run(avatar, id);
}

export function deleteAccountRow(id: string): void {
  getDb().query("DELETE FROM account WHERE id = ?").run(id);
}

// ---------------------------------------------------------------- mailboxes

export function replaceMailboxes(
  accountId: string,
  boxes: Array<{
    path: string;
    name: string;
    role: MailboxRole;
    delimiter: string;
    specialUse?: string;
    subscribed: boolean;
  }>,
): void {
  const db = getDb();
  const tx = db.transaction(() => {
    db.query("DELETE FROM mailbox WHERE account_id = ?").run(accountId);
    const stmt = db.query(
      `INSERT INTO mailbox (account_id, path, name, role, delimiter, special_use, subscribed)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const box of boxes) {
      stmt.run(
        accountId,
        box.path,
        box.name,
        box.role,
        box.delimiter,
        box.specialUse ?? null,
        box.subscribed ? 1 : 0,
      );
    }
  });
  tx();
}

export function listMailboxRows(accountId?: string): MailboxRow[] {
  const db = getDb();
  if (accountId) {
    return db
      .query("SELECT * FROM mailbox WHERE account_id = ? ORDER BY role, name")
      .all(accountId) as MailboxRow[];
  }
  return db.query("SELECT * FROM mailbox ORDER BY account_id, role, name").all() as MailboxRow[];
}

export function getMailboxRow(accountId: string, path: string): MailboxRow | null {
  return (
    (getDb()
      .query("SELECT * FROM mailbox WHERE account_id = ? AND path = ?")
      .get(accountId, path) as MailboxRow) ?? null
  );
}

// ------------------------------------------------------------ mailbox state

export function getMailboxState(accountId: string, path: string): MailboxStateRow | null {
  return (
    (getDb()
      .query("SELECT * FROM mailbox_state WHERE account_id = ? AND path = ?")
      .get(accountId, path) as MailboxStateRow) ?? null
  );
}

export function upsertMailboxState(row: {
  accountId: string;
  path: string;
  uidValidity: number;
  uidNext: number;
  /** Lowest UID the first sync covered; omitted or 0 keeps what is stored. */
  windowStart?: number;
  highestModSeq: number;
  existsCount: number;
  lastSyncedAt: string;
}): void {
  // These columns are NOT NULL. Bun's SQLite binding turns NaN into NULL,
  // which produced `NOT NULL constraint failed: mailbox_state.uid_next` for
  // folders whose SELECT response omitted UIDNEXT.
  const safe = (value: number): number => {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : 0;
  };
  getDb()
    .query(
      `INSERT INTO mailbox_state
         (account_id, path, uid_validity, uid_next, window_start, highest_mod_seq, exists_count, last_synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, path) DO UPDATE SET
         uid_validity = excluded.uid_validity,
         uid_next = excluded.uid_next,
         window_start = CASE
           WHEN excluded.window_start > 0 THEN excluded.window_start
           ELSE mailbox_state.window_start
         END,
         highest_mod_seq = excluded.highest_mod_seq,
         exists_count = excluded.exists_count,
         last_synced_at = excluded.last_synced_at`,
    )
    .run(
      row.accountId,
      row.path,
      safe(row.uidValidity),
      safe(row.uidNext),
      safe(row.windowStart ?? 0),
      safe(row.highestModSeq),
      safe(row.existsCount),
      row.lastSyncedAt,
    );
}

// ---------------------------------------------------------------- threads

/**
 * Moves a folder's sync cursor past a UID the server has already handed out,
 * so the next incremental sync does not fetch a copy this client just stored.
 */
export function bumpMailboxUidNext(accountId: string, path: string, uid: number): void {
  getDb()
    .query(
      "UPDATE mailbox_state SET uid_next = MAX(uid_next, ?) WHERE account_id = ? AND path = ?",
    )
    .run(uid + 1, accountId, path);
}

export function findThreadByRef(accountId: string, ref: string): number | null {
  const row = getDb()
    .query("SELECT thread_id FROM message_ref WHERE account_id = ? AND ref = ?")
    .get(accountId, ref) as { thread_id: number } | null;
  return row?.thread_id ?? null;
}

export function createThread(row: {
  accountId: string;
  subject: string;
  snippet: string;
  date: string;
}): number {
  const result = getDb()
    .query(
      `INSERT INTO thread (account_id, subject, snippet, last_date, created_at)
       VALUES (?, ?, ?, ?, ?) RETURNING id`,
    )
    .get(row.accountId, row.subject, row.snippet, row.date, row.date) as { id: number };
  return result.id;
}

export function addThreadRef(accountId: string, ref: string, threadId: number): void {
  if (!ref) return;
  getDb()
    .query(
      "INSERT OR IGNORE INTO message_ref (account_id, ref, thread_id) VALUES (?, ?, ?)",
    )
    .run(accountId, ref, threadId);
}

export function getThreadRow(id: number): ThreadWithAccount | null {
  return (
    (getDb()
      .query(
        `SELECT t.*, a.email AS account_email, a.color AS account_color,
                a.provider AS account_provider
         FROM thread t JOIN account a ON a.id = t.account_id
         WHERE t.id = ?`,
      )
      .get(id) as ThreadWithAccount) ?? null
  );
}

export function recomputeThread(threadId: number): void {
  const db = getDb();
  const stats = db
    .query(
      `SELECT COUNT(*) AS count,
              MAX(sort_date) AS last_date,
              MAX(is_unread) AS unread,
              MAX(is_starred) AS starred,
              MAX(has_attachment) AS attachment,
              MAX(in_inbox) AS inbox,
              MAX(is_sent) AS sent,
              MAX(is_draft) AS draft,
              MAX(is_trash) AS trash,
              MAX(is_spam) AS spam
       FROM message WHERE thread_id = ?`,
    )
    .get(threadId) as {
    count: number;
    last_date: string | null;
    unread: number | null;
    starred: number | null;
    attachment: number | null;
    inbox: number | null;
    sent: number | null;
    draft: number | null;
    trash: number | null;
    spam: number | null;
  };

  if (!stats || stats.count === 0) {
    db.query("DELETE FROM message_ref WHERE thread_id = ?").run(threadId);
    db.query("DELETE FROM thread WHERE id = ?").run(threadId);
    return;
  }

  const latest = db
    .query(
      `SELECT subject, snippet, from_name, from_address, to_json
       FROM message WHERE thread_id = ?
       ORDER BY sort_date DESC, id DESC LIMIT 1`,
    )
    .get(threadId) as {
    subject: string;
    snippet: string;
    from_name: string | null;
    from_address: string | null;
    to_json: string;
  } | null;

  const participants = new Map<string, { name?: string; address: string }>();
  const addParticipant = (name: string | null, address: string | null) => {
    if (!address) return;
    const key = address.toLowerCase();
    if (!participants.has(key)) {
      participants.set(key, { name: name || undefined, address });
    }
  };

  const rows = db
    .query("SELECT from_name, from_address, to_json, cc_json FROM message WHERE thread_id = ?")
    .all(threadId) as Array<{
    from_name: string | null;
    from_address: string | null;
    to_json: string;
    cc_json: string;
  }>;
  for (const row of rows) {
    addParticipant(row.from_name, row.from_address);
    try {
      for (const to of JSON.parse(row.to_json) as Array<{ name?: string; address: string }>) {
        addParticipant(to.name ?? null, to.address);
      }
      for (const cc of JSON.parse(row.cc_json) as Array<{ name?: string; address: string }>) {
        addParticipant(cc.name ?? null, cc.address);
      }
    } catch {
      // ignore malformed participant lists
    }
  }

  db.query(
    `UPDATE thread SET
       subject = COALESCE(NULLIF(?, ''), subject),
       snippet = ?,
       participants = ?,
       last_date = ?,
       message_count = ?,
       has_unread = ?,
       has_starred = ?,
       has_attachment = ?,
       in_inbox = ?,
       has_sent = ?,
       has_draft = ?,
       is_trash = ?,
       is_spam = ?
     WHERE id = ?`,
  ).run(
    latest?.subject ?? "",
    latest?.snippet ?? "",
    JSON.stringify([...participants.values()]),
    stats.last_date ?? new Date(0).toISOString(),
    stats.count,
    stats.unread ? 1 : 0,
    stats.starred ? 1 : 0,
    stats.attachment ? 1 : 0,
    stats.inbox ? 1 : 0,
    stats.sent ? 1 : 0,
    stats.draft ? 1 : 0,
    stats.trash ? 1 : 0,
    stats.spam ? 1 : 0,
    threadId,
  );
}

export function listThreadRows(query: ThreadQuery & { limit: number; offset: number }): {
  rows: ThreadWithAccount[];
  total: number;
} {
  const db = getDb();
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (query.view === "unified") {
    where.push("t.in_inbox = 1");
  } else if (query.view === "account") {
    where.push("t.account_id = ? AND t.in_inbox = 1");
    params.push(query.accountId!);
  } else if (query.view === "sent") {
    where.push("t.has_sent = 1");
    if (query.accountId) {
      where.push("t.account_id = ?");
      params.push(query.accountId);
    }
  } else if (query.view === "mailbox") {
    where.push(
      "EXISTS (SELECT 1 FROM message m WHERE m.thread_id = t.id AND m.account_id = ? AND m.mailbox_path = ?)",
    );
    params.push(query.accountId!, query.mailboxPath!);
  } else if (query.view === "flagged") {
    // 163 "red flag" mail: only red-flagged messages that are still in the inbox.
    where.push(
      "t.account_id = ? AND EXISTS (SELECT 1 FROM message m WHERE m.thread_id = t.id AND m.in_inbox = 1 AND m.is_starred = 1)",
    );
    params.push(query.accountId!);
  } else if (query.view === "search") {
    const term = (query.q ?? "").trim();
    if (!term) return { rows: [], total: 0 };
    if (term.length >= 3) {
      where.push(
        "t.id IN (SELECT m.thread_id FROM message_search ms JOIN message m ON m.id = ms.message_id WHERE message_search MATCH ?)",
      );
      params.push(ftsQuery(term));
    } else {
      where.push(
        `t.id IN (SELECT m.thread_id FROM message m
                  LEFT JOIN message_body b ON b.message_id = m.id
                  WHERE m.subject LIKE ? OR m.from_address LIKE ? OR m.from_name LIKE ?
                     OR m.snippet LIKE ? OR b.text LIKE ? OR b.html LIKE ?)`,
      );
      const like = `%${term}%`;
      params.push(like, like, like, like, like, like);
    }
    if (query.accountId) {
      where.push("t.account_id = ?");
      params.push(query.accountId);
    }
  } else {
    where.push("t.in_inbox = 1");
  }

  if (query.unreadOnly) {
    where.push("t.has_unread = 1");
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const totalRow = db
    .query(`SELECT COUNT(*) AS count FROM thread t ${whereSql}`)
    .get(...params) as { count: number };

  const rows = db
    .query(
      `SELECT t.*, a.email AS account_email, a.color AS account_color,
              a.provider AS account_provider,
              (SELECT m.id FROM message m
               WHERE m.thread_id = t.id
               ORDER BY m.sort_date DESC, m.id DESC LIMIT 1) AS latest_message_id,
              (SELECT m.otp_code FROM message m
               WHERE m.thread_id = t.id AND m.otp_code IS NOT NULL
               ORDER BY m.sort_date DESC, m.id DESC LIMIT 1) AS otp_code,
              (SELECT m.otp_confidence FROM message m
               WHERE m.thread_id = t.id AND m.otp_code IS NOT NULL
               ORDER BY m.sort_date DESC, m.id DESC LIMIT 1) AS otp_confidence,
              -- The date of the message that carries the code, not of the
              -- conversation: a fresh reply must not make an old code look
              -- fresh, and an old reply must not hide a new one.
              (SELECT m.sort_date FROM message m
               WHERE m.thread_id = t.id AND m.otp_code IS NOT NULL
               ORDER BY m.sort_date DESC, m.id DESC LIMIT 1) AS otp_date
       FROM thread t JOIN account a ON a.id = t.account_id
       ${whereSql}
       ORDER BY t.last_date DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, query.limit, query.offset) as ThreadWithAccount[];

  return { rows, total: totalRow.count };
}

function ftsQuery(term: string): string {
  return term
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => `"${part.replace(/"/g, '""')}"`)
    .join(" AND ");
}

// ---------------------------------------------------------------- messages

export interface UpsertMessageInput {
  accountId: string;
  mailboxPath: string;
  role: string;
  uid: number;
  uidValidity: number;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  threadId: number;
  subject: string;
  fromName: string | null;
  fromAddress: string | null;
  to: Array<{ name?: string; address: string }>;
  cc: Array<{ name?: string; address: string }>;
  replyTo: Array<{ name?: string; address: string }>;
  /** Whether the Reply-To header has been read from the server for this copy. */
  replyToChecked: boolean;
  dateSent: string | null;
  dateReceived: string;
  sortDate: string;
  snippet: string;
  size: number;
  hasAttachment: boolean;
  isUnread: boolean;
  isStarred: boolean;
  isAnswered: boolean;
  isDraft: boolean;
  inInbox: boolean;
  isSent: boolean;
  isTrash: boolean;
  isSpam: boolean;
  bodyState: number;
  /** Flattened BODYSTRUCTURE leaves, or null when the server did not send it. */
  structureJson: string | null;
  createdAt: string;
}

export function upsertMessage(input: UpsertMessageInput): number {
  const row = getDb()
    .query(
      `INSERT INTO message (
         account_id, mailbox_path, role, uid, uid_validity, message_id, in_reply_to,
         references_json, thread_id, subject, from_name, from_address, to_json, cc_json,
         reply_to_json, reply_to_checked, date_sent, date_received, sort_date, snippet, size,
         has_attachment,
         is_unread, is_starred, is_answered, is_draft, in_inbox, is_sent, is_trash, is_spam,
         body_state, structure_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, mailbox_path, uid_validity, uid) DO UPDATE SET
         message_id = excluded.message_id,
         in_reply_to = excluded.in_reply_to,
         references_json = excluded.references_json,
         thread_id = excluded.thread_id,
         subject = excluded.subject,
         from_name = excluded.from_name,
         from_address = excluded.from_address,
         to_json = excluded.to_json,
         cc_json = excluded.cc_json,
         reply_to_checked = 1,
         -- A header fetch without Reply-To must not erase what an earlier one
         -- learned, so an empty list keeps the stored addresses.
         reply_to_json = CASE
           WHEN excluded.reply_to_json <> '[]' THEN excluded.reply_to_json
           ELSE message.reply_to_json
         END,
         date_sent = excluded.date_sent,
         date_received = excluded.date_received,
         sort_date = excluded.sort_date,
         size = excluded.size,
         -- A fetch without BODYSTRUCTURE knows nothing about attachments and
         -- must not overwrite what an earlier one learned.
         has_attachment = CASE
           WHEN excluded.structure_json IS NOT NULL THEN excluded.has_attachment
           ELSE message.has_attachment
         END,
         structure_json = COALESCE(excluded.structure_json, message.structure_json),
         is_unread = excluded.is_unread,
         is_starred = excluded.is_starred,
         is_answered = excluded.is_answered,
         is_draft = excluded.is_draft,
         in_inbox = excluded.in_inbox,
         is_sent = excluded.is_sent,
         is_trash = excluded.is_trash,
         is_spam = excluded.is_spam
       RETURNING id`,
    )
    .get(
      input.accountId,
      input.mailboxPath,
      input.role,
      input.uid,
      input.uidValidity,
      input.messageId,
      input.inReplyTo,
      JSON.stringify(input.references),
      input.threadId,
      input.subject,
      input.fromName,
      input.fromAddress,
      JSON.stringify(input.to),
      JSON.stringify(input.cc),
      JSON.stringify(input.replyTo),
      input.replyToChecked ? 1 : 0,
      input.dateSent,
      input.dateReceived,
      input.sortDate,
      input.snippet,
      input.size,
      input.hasAttachment ? 1 : 0,
      input.isUnread ? 1 : 0,
      input.isStarred ? 1 : 0,
      input.isAnswered ? 1 : 0,
      input.isDraft ? 1 : 0,
      input.inInbox ? 1 : 0,
      input.isSent ? 1 : 0,
      input.isTrash ? 1 : 0,
      input.isSpam ? 1 : 0,
      input.bodyState,
      input.structureJson,
      input.createdAt,
    ) as { id: number };
  return row.id;
}

export function getMessageRow(id: number): MessageRow | null {
  return (getDb().query("SELECT * FROM message WHERE id = ?").get(id) as MessageRow) ?? null;
}

export function getMessageByMessageId(
  accountId: string,
  messageId: string,
): MessageRow | null {
  return (
    (getDb()
      .query(
        "SELECT * FROM message WHERE account_id = ? AND message_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(accountId, messageId) as MessageRow) ?? null
  );
}

export function getMessageByUid(
  accountId: string,
  path: string,
  uidValidity: number,
  uid: number,
): MessageRow | null {
  return (
    (getDb()
      .query(
        "SELECT * FROM message WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ? AND uid = ?",
      )
      .get(accountId, path, uidValidity, uid) as MessageRow) ?? null
  );
}

export function listMessageUids(
  accountId: string,
  path: string,
  uidValidity: number,
): number[] {
  return (
    getDb()
      .query(
        "SELECT uid FROM message WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ? AND uid > 0",
      )
      .all(accountId, path, uidValidity) as Array<{ uid: number }>
  ).map((row) => row.uid);
}

/** Whether this exact server copy is already stored locally. */
export function messageExists(
  accountId: string,
  path: string,
  uidValidity: number,
  uid: number,
): boolean {
  return Boolean(
    getDb()
      .query(
        "SELECT 1 FROM message WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ? AND uid = ?",
      )
      .get(accountId, path, uidValidity, uid),
  );
}

export function listMessagesByThread(threadId: number): MessageRow[] {
  return getDb()
    .query("SELECT * FROM message WHERE thread_id = ? ORDER BY sort_date ASC, id ASC")
    .all(threadId) as MessageRow[];
}

/** Highest local message id of one folder, 0 when it holds none. */
export function maxMessageId(accountId: string, path: string): number {
  const row = getDb()
    .query("SELECT MAX(id) AS id FROM message WHERE account_id = ? AND mailbox_path = ?")
    .get(accountId, path) as { id: number | null } | null;
  return Number(row?.id ?? 0);
}

/** Newest messages of one folder that were stored after `afterId`. */
export function listMessagesAfterId(
  accountId: string,
  path: string,
  afterId: number,
  limit: number,
): MessageRow[] {
  return getDb()
    .query(
      `SELECT * FROM message
       WHERE account_id = ? AND mailbox_path = ? AND id > ?
       ORDER BY sort_date DESC, id DESC
       LIMIT ?`,
    )
    .all(accountId, path, afterId, limit) as MessageRow[];
}

/**
 * Unread messages of one folder with the UIDVALIDITY generation they belong
 * to. "Mark all read" stores \Seen for exactly these UIDs.
 */
export function listUnreadMessageRows(
  accountId: string,
  path: string,
): Array<{ id: number; uid: number; uid_validity: number }> {
  return getDb()
    .query(
      `SELECT id, uid, uid_validity FROM message
       WHERE account_id = ? AND mailbox_path = ? AND is_unread = 1
       ORDER BY id`,
    )
    .all(accountId, path) as Array<{ id: number; uid: number; uid_validity: number }>;
}

/**
 * Mark the given messages read and refresh the threads that held them. Only
 * those rows change, so mail in other folders of the same conversation stays
 * unread and its thread keeps `has_unread`. Returns how many rows changed.
 */
export function markMessagesRead(ids: number[]): number {
  if (!ids.length) return 0;
  const db = getDb();
  return db.transaction(() => {
    const find = db.query("SELECT thread_id FROM message WHERE id = ? AND is_unread = 1");
    const update = db.query("UPDATE message SET is_unread = 0 WHERE id = ? AND is_unread = 1");
    const threads = new Set<number>();
    let changes = 0;
    for (const id of ids) {
      const row = find.get(id) as { thread_id: number } | null;
      if (!row) continue;
      update.run(id);
      threads.add(row.thread_id);
      changes += 1;
    }
    for (const threadId of threads) recomputeThread(threadId);
    return changes;
  })();
}

/**
 * Mark every unread message of one folder read locally, without touching the
 * server. Used for accounts that have no IMAP connection to store the flag on.
 */
export function markMailboxMessagesRead(accountId: string, path: string): number {
  return markMessagesRead(
    listUnreadMessageRows(accountId, path).map((row) => row.id),
  );
}

export function updateMessageFlags(
  id: number,
  flags: { isUnread?: boolean; isStarred?: boolean; isAnswered?: boolean },
): void {
  const sets: string[] = [];
  const params: Array<number> = [];
  if (flags.isUnread !== undefined) {
    sets.push("is_unread = ?");
    params.push(flags.isUnread ? 1 : 0);
  }
  if (flags.isStarred !== undefined) {
    sets.push("is_starred = ?");
    params.push(flags.isStarred ? 1 : 0);
  }
  if (flags.isAnswered !== undefined) {
    sets.push("is_answered = ?");
    params.push(flags.isAnswered ? 1 : 0);
  }
  if (!sets.length) return;
  params.push(id);
  getDb().query(`UPDATE message SET ${sets.join(", ")} WHERE id = ?`).run(...params);
}

export function setBodyState(id: number, state: number): void {
  getDb().query("UPDATE message SET body_state = ? WHERE id = ?").run(state, id);
}

export function saveMessageBody(
  messageId: number,
  body: { html: string | null; text: string | null; headers: string },
): void {
  getDb()
    .query(
      `INSERT INTO message_body (message_id, html, text, headers, fetched_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(message_id) DO UPDATE SET
         html = excluded.html, text = excluded.text, headers = excluded.headers,
         fetched_at = excluded.fetched_at`,
    )
    .run(messageId, body.html, body.text, body.headers, new Date().toISOString());
  getDb().query("UPDATE message SET body_state = 1 WHERE id = ?").run(messageId);
}

export function getMessageBody(
  messageId: number,
): { html: string | null; text: string | null } | null {
  const row = getDb()
    .query("SELECT html, text FROM message_body WHERE message_id = ?")
    .get(messageId) as { html: string | null; text: string | null } | null;
  return row ?? null;
}

export function getMessageBodyRecord(
  messageId: number,
): { html: string | null; text: string | null; headers: string } | null {
  return (
    (getDb()
      .query("SELECT html, text, headers FROM message_body WHERE message_id = ?")
      .get(messageId) as {
      html: string | null;
      text: string | null;
      headers: string;
    } | null) ?? null
  );
}

export function updateDraftMessageSummary(
  id: number,
  input: {
    subject: string;
    to: Array<{ name?: string; address: string }>;
    cc: Array<{ name?: string; address: string }>;
    snippet: string;
    date: string;
  },
): void {
  getDb()
    .query(
      `UPDATE message
       SET subject = ?, to_json = ?, cc_json = ?, snippet = ?, sort_date = ?,
           date_sent = ?
       WHERE id = ?`,
    )
    .run(
      input.subject,
      JSON.stringify(input.to),
      JSON.stringify(input.cc),
      input.snippet,
      input.date,
      input.date,
      id,
    );
}

export function updateMessageSnippet(id: number, snippet: string): void {
  getDb().query("UPDATE message SET snippet = ? WHERE id = ?").run(snippet, id);
}

/**
 * Stores the Reply-To addresses read from the server for one message and
 * marks them as read, so a message without a Reply-To header is not asked
 * about again on every reply.
 */
export function updateMessageReplyTo(
  id: number,
  replyTo: Array<{ name?: string; address: string }>,
): void {
  getDb()
    .query("UPDATE message SET reply_to_json = ?, reply_to_checked = 1 WHERE id = ?")
    .run(JSON.stringify(replyTo), id);
}

export function updateMessageAttachmentFlag(id: number, has: boolean): void {
  getDb().query("UPDATE message SET has_attachment = ? WHERE id = ?").run(has ? 1 : 0, id);
}

export function setMessageShowImages(id: number, show: boolean): void {
  getDb().query("UPDATE message SET show_images = ? WHERE id = ?").run(show ? 1 : 0, id);
}

export function deleteMessageRow(id: number): void {
  getDb().query("DELETE FROM message WHERE id = ?").run(id);
}

export function deleteMessagesForMailbox(accountId: string, path: string): void {
  const db = getDb();
  const threads = db
    .query("SELECT DISTINCT thread_id FROM message WHERE account_id = ? AND mailbox_path = ?")
    .all(accountId, path) as Array<{ thread_id: number }>;
  db.query("DELETE FROM message WHERE account_id = ? AND mailbox_path = ?").run(accountId, path);
  for (const thread of threads) recomputeThread(thread.thread_id);
}

/** Every stored copy of one folder, oldest row first. */
/**
 * Follows the sync cursor of a folder that was renamed on the server, so the
 * folder does not fetch everything it holds again.
 */
export function renameMailboxState(
  accountId: string,
  fromPrefix: string,
  toPrefix: string,
  delimiter: string,
): void {
  const db = getDb();
  const rows = db
    .query("SELECT path FROM mailbox_state WHERE account_id = ?")
    .all(accountId) as Array<{ path: string }>;
  const update = db.query(
    "UPDATE mailbox_state SET path = ? WHERE account_id = ? AND path = ?",
  );
  for (const row of rows) {
    if (row.path !== fromPrefix && !row.path.startsWith(fromPrefix + delimiter)) {
      continue;
    }
    update.run(toPrefix + row.path.slice(fromPrefix.length), accountId, row.path);
  }
}

/**
 * Follows a folder that was renamed on the server. The mail stored under the
 * old path moves with it, the folders below it included.
 */
export function renameMailboxPaths(
  accountId: string,
  fromPrefix: string,
  toPrefix: string,
  delimiter: string,
): void {
  const db = getDb();
  const rows = db
    .query("SELECT id, mailbox_path FROM message WHERE account_id = ?")
    .all(accountId) as Array<{ id: number; mailbox_path: string }>;
  const update = db.query("UPDATE message SET mailbox_path = ? WHERE id = ?");
  for (const row of rows) {
    const path = row.mailbox_path;
    if (path !== fromPrefix && !path.startsWith(fromPrefix + delimiter)) continue;
    update.run(toPrefix + path.slice(fromPrefix.length), row.id);
  }
}

export function listMessagesForMailbox(accountId: string, path: string): MessageRow[] {
  return getDb()
    .query("SELECT * FROM message WHERE account_id = ? AND mailbox_path = ? ORDER BY id")
    .all(accountId, path) as MessageRow[];
}

export interface MessageFlagRow {
  id: number;
  uid: number;
  thread_id: number;
  is_unread: number;
  is_starred: number;
  is_answered: number;
}

/** What the local index believes about the flags of one folder's messages. */
export function listMessageFlagRows(
  accountId: string,
  path: string,
  uidValidity: number,
): MessageFlagRow[] {
  return getDb()
    .query(
      `SELECT id, uid, thread_id, is_unread, is_starred, is_answered FROM message
       WHERE account_id = ? AND mailbox_path = ? AND uid_validity = ? AND uid > 0`,
    )
    .all(accountId, path, uidValidity) as MessageFlagRow[];
}

/**
 * Changes one message's folder in place after the server moved it. The row
 * keeps its body and attachments; only where it lives and its UID there
 * change, together with the flags that follow the folder's role.
 */
export function relocateMessageRow(
  id: number,
  target: { mailboxPath: string; role: MailboxRole; uid: number; uidValidity: number },
): void {
  getDb()
    .query(
      `UPDATE message SET
         mailbox_path = ?, role = ?, uid = ?, uid_validity = ?,
         in_inbox = ?, is_sent = ?, is_trash = ?, is_spam = ?
       WHERE id = ?`,
    )
    .run(
      target.mailboxPath,
      target.role,
      target.uid,
      target.uidValidity,
      target.role === "inbox" ? 1 : 0,
      target.role === "sent" ? 1 : 0,
      target.role === "trash" ? 1 : 0,
      target.role === "spam" ? 1 : 0,
      id,
    );
}

/**
 * Removes messages together with everything that points at them: the search
 * entries, the local drafts linked to a server copy, and any thread left
 * without messages. Returns how many rows were removed.
 */
export function removeMessageRows(ids: number[]): number {
  if (!ids.length) return 0;
  const db = getDb();
  return db.transaction(() => {
    const find = db.query("SELECT thread_id FROM message WHERE id = ?");
    const threads = new Set<number>();
    let removed = 0;
    for (const id of ids) {
      const row = find.get(id) as { thread_id: number } | null;
      if (!row) continue;
      threads.add(row.thread_id);
      db.query("DELETE FROM message_search WHERE message_id = ?").run(id);
      db.query("DELETE FROM draft WHERE server_message_id = ?").run(id);
      db.query("DELETE FROM message WHERE id = ?").run(id);
      removed += 1;
    }
    for (const threadId of threads) recomputeThread(threadId);
    return removed;
  })();
}

// ------------------------------------------------------------- attachments

export function addAttachment(row: {
  messageId: number;
  partId: string;
  filename: string;
  mimeType: string;
  size: number;
  contentId: string | null;
  isInline: boolean;
  localPath: string | null;
}): void {
  getDb()
    .query(
      `INSERT INTO attachment (message_id, part_id, filename, mime_type, size, content_id, is_inline, local_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.messageId,
      row.partId,
      row.filename,
      row.mimeType,
      row.size,
      row.contentId,
      row.isInline ? 1 : 0,
      row.localPath,
    );
}

export function listAttachments(messageId: number): AttachmentRow[] {
  return getDb()
    .query("SELECT * FROM attachment WHERE message_id = ? ORDER BY id")
    .all(messageId) as AttachmentRow[];
}

export function getAttachment(id: number): AttachmentRow | null {
  return (
    (getDb().query("SELECT * FROM attachment WHERE id = ?").get(id) as AttachmentRow) ?? null
  );
}

/** Records where a downloaded attachment was written, with its real size. */
export function setAttachmentLocalPath(id: number, localPath: string, size: number): void {
  getDb()
    .query("UPDATE attachment SET local_path = ?, size = ? WHERE id = ?")
    .run(localPath, size, id);
}

/**
 * Newest INBOX messages of one account whose body is not stored yet. Mail
 * stored before the MIME structure was kept is included: its structure is
 * fetched once, right before its body text.
 */
export function listInboxMessagesWithoutBody(accountId: string, limit: number): MessageRow[] {
  return getDb()
    .query(
      `SELECT * FROM message
       WHERE account_id = ? AND in_inbox = 1 AND body_state = 0
       ORDER BY sort_date DESC, id DESC
       LIMIT ?`,
    )
    .all(accountId, limit) as MessageRow[];
}

/** Unread messages in every account's INBOX: the number the Dock badge shows. */
export function unifiedInboxUnreadCount(): number {
  const row = getDb()
    .query("SELECT COUNT(*) AS count FROM message WHERE in_inbox = 1 AND is_unread = 1")
    .get() as { count: number };
  return row.count;
}

/** Stores a message's MIME structure and what it says about attachments. */export function setMessageStructure(
  id: number,
  structureJson: string,
  hasAttachment: boolean,
): void {
  getDb()
    .query("UPDATE message SET structure_json = ?, has_attachment = ? WHERE id = ?")
    .run(structureJson, hasAttachment ? 1 : 0, id);
}

// --------------------------------------------------------------------- FTS

export function indexMessage(messageId: number): void {
  const db = getDb();
  const row = db
    .query(
      `SELECT m.subject, m.from_name, m.from_address, m.to_json, m.cc_json, m.snippet,
              b.text, b.html
       FROM message m LEFT JOIN message_body b ON b.message_id = m.id
       WHERE m.id = ?`,
    )
    .get(messageId) as {
    subject: string;
    from_name: string | null;
    from_address: string | null;
    to_json: string;
    cc_json: string;
    snippet: string;
    text: string | null;
    html: string | null;
  } | null;
  if (!row) return;

  let recipients = "";
  try {
    const people = [
      ...(JSON.parse(row.to_json) as Array<{ name?: string; address: string }>),
      ...(JSON.parse(row.cc_json) as Array<{ name?: string; address: string }>),
    ];
    recipients = people.map((p) => `${p.name ?? ""} ${p.address}`).join(" ");
  } catch {
    // ignore
  }

  const body = row.text?.trim() || (row.html ? stripHtml(row.html) : "") || row.snippet;
  db.query("DELETE FROM message_search WHERE message_id = ?").run(messageId);
  db.query(
    "INSERT INTO message_search (message_id, subject, sender, recipients, snippet, body) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(
    messageId,
    row.subject,
    `${row.from_name ?? ""} ${row.from_address ?? ""}`,
    recipients,
    row.snippet,
    body,
  );

  // The index pass is also the "we now know what this mail says" moment, so
  // the code is read here once and stored for the list and the reader.
  refreshMessageOtp(messageId);
}

// ---------------------------------------------------------------- export

/** One row per message, newest first, for the conversations being exported. */
export function listMessagesForThreads(threadIds: number[]): MessageRow[] {
  if (!threadIds.length) return [];
  const placeholders = threadIds.map(() => "?").join(",");
  return getDb()
    .query(
      `SELECT * FROM message WHERE thread_id IN (${placeholders})
       ORDER BY sort_date DESC, id DESC`,
    )
    .all(...threadIds) as MessageRow[];
}

// --------------------------------------------------------- one-time codes

/** Sender+subject shapes the user said are not codes; a small kv JSON list. */
const OTP_DISMISSED_KEY = "otp.dismissed";
const OTP_DISMISSED_LIMIT = 500;

export function listOtpDismissed(): string[] {
  const stored = kvGet(OTP_DISMISSED_KEY);
  if (!stored) return [];
  try {
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function isOtpDismissed(fingerprint: string): boolean {
  return listOtpDismissed().includes(fingerprint);
}

/**
 * Remember that this sender's mail is not a code, and blank the code already
 * stored for its siblings so the chip disappears everywhere at once.
 */
export function dismissOtpFingerprint(fingerprint: string): void {
  const list = listOtpDismissed().filter((item) => item !== fingerprint);
  list.unshift(fingerprint);
  kvSet(OTP_DISMISSED_KEY, JSON.stringify(list.slice(0, OTP_DISMISSED_LIMIT)));
  clearOtpByFingerprint(fingerprint);
}

export function clearOtpByFingerprint(fingerprint: string): void {
  getDb()
    .query(
      "UPDATE message SET otp_code = NULL, otp_confidence = 0, otp_source = NULL WHERE otp_fingerprint = ?",
    )
    .run(fingerprint);
}

export function setMessageOtp(
  messageId: number,
  code: string | null,
  confidence: number,
  fingerprint: string,
  source: OtpSource | null,
): void {
  getDb()
    .query(
      "UPDATE message SET otp_code = ?, otp_confidence = ?, otp_fingerprint = ?, otp_source = ? WHERE id = ?",
    )
    .run(code, code ? confidence : 0, fingerprint, code ? source : null, messageId);
}

export interface MessageOtpResult {
  code: string | null;
  confidence: number;
  fingerprint: string;
}

/** Messages that carry a stored code, for a re-read after the rules change. */
export function listOtpMessageIds(): number[] {
  return (
    getDb().query("SELECT id FROM message WHERE otp_code IS NOT NULL").all() as Array<{
      id: number;
    }>
  ).map((row) => row.id);
}

/**
 * Read the one-time code out of a stored message and keep it. Called from the
 * index pass (headers + snippet, then again once the body is cached), so a
 * mail never needs an extra IMAP fetch just to be recognised.
 */
export function refreshMessageOtp(messageId: number): MessageOtpResult | null {
  const row = getDb()
    .query(
      `SELECT m.subject, m.from_address, m.is_draft, m.snippet, m.otp_code,
              m.otp_confidence, m.otp_source, b.text, b.html
       FROM message m LEFT JOIN message_body b ON b.message_id = m.id
       WHERE m.id = ?`,
    )
    .get(messageId) as {
    subject: string;
    from_address: string | null;
    is_draft: number;
    snippet: string;
    otp_code: string | null;
    otp_confidence: number;
    otp_source: OtpSource | null;
    text: string | null;
    html: string | null;
  } | null;
  if (!row) return null;

  const fingerprint = otpFingerprint(row.from_address, row.subject);
  const bodyText = row.text?.trim() ? row.text : null;
  const input = {
    subject: row.subject,
    // The body wins; the snippet is the fallback until it is cached.
    text: bodyText ?? (row.html ? null : row.snippet),
    html: bodyText ? null : row.html,
    fromAddress: row.from_address,
  };

  // A draft has no code to offer, and a dismissed sender shape means the user
  // said this mail is not a code. A stored code from before either state
  // cannot survive this pass.
  if (row.is_draft || isOtpDismissed(fingerprint)) {
    if (row.otp_code) setMessageOtp(messageId, null, 0, fingerprint, null);
    return { code: null, confidence: 0, fingerprint };
  }

  const detection = detectOtp(input);
  if (detection) {
    setMessageOtp(messageId, detection.code, detection.confidence, fingerprint, "rule");
    return { code: detection.code, confidence: detection.confidence, fingerprint };
  }

  if (row.otp_code) {
    // A model may have read a code the rules cannot see. Reading the mail
    // again (the body arrives, a flag changes) must not erase that answer.
    if (row.otp_source === "ai") {
      setMessageOtp(messageId, row.otp_code, row.otp_confidence, fingerprint, "ai");
      return { code: row.otp_code, confidence: row.otp_confidence, fingerprint };
    }

    if (row.otp_source === null) {
      // A code stored before the source existed. The v2 rules only removed
      // credit from letters-only candidates, so a code the v1 rules would
      // also have found is an old rule hit; one the old rules never found
      // came from the model and is kept (and marked as such).
      const legacy = detectOtp({ ...input, legacyLetterStandalone: true });
      if (legacy && otpKey(legacy.code) === otpKey(row.otp_code)) {
        setMessageOtp(messageId, null, 0, fingerprint, null);
        return { code: null, confidence: 0, fingerprint };
      }
      setMessageOtp(messageId, row.otp_code, row.otp_confidence, fingerprint, "ai");
      return { code: row.otp_code, confidence: row.otp_confidence, fingerprint };
    }
    // A code the rules stored under v2 that the rules no longer accept is a
    // false positive (for example a v1 letters-only brand). Clear it.
  }

  setMessageOtp(messageId, null, 0, fingerprint, null);
  return { code: null, confidence: 0, fingerprint };
}

/** Compare codes the way detectOtp deduplicates its candidates. */
function otpKey(code: string): string {
  return code.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
}

export function deleteFromIndex(messageId: number): void {
  getDb().query("DELETE FROM message_search WHERE message_id = ?").run(messageId);
}

// ------------------------------------------------------------------ counts

export function mailboxCounts(): Array<{
  accountId: string;
  path: string;
  unread: number;
  total: number;
}> {
  const rows = getDb()
    .query(
      `SELECT account_id, mailbox_path, SUM(is_unread) AS unread, COUNT(*) AS total
       FROM message GROUP BY account_id, mailbox_path`,
    )
    .all() as Array<{ account_id: string; mailbox_path: string; unread: number; total: number }>;
  return rows.map((r) => ({
    accountId: r.account_id,
    path: r.mailbox_path,
    unread: r.unread ?? 0,
    total: r.total ?? 0,
  }));
}

// ------------------------------------------------------------------ drafts

export interface DraftRow {
  id: string;
  account_id: string | null;
  to_json: string;
  cc_json: string;
  bcc_json: string;
  subject: string;
  body: string;
  html: string;
  attachments_json: string;
  in_reply_to: string | null;
  references_json: string;
  message_id: string | null;
  server_message_id: number | null;
  updated_at: string;
}

export interface DraftInput {
  id: string;
  accountId: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html: string;
  attachments: OutgoingAttachment[];
  inReplyTo?: string | null;
  references: string[];
  messageId?: string | null;
  serverMessageId?: number | null;
}

export function saveDraft(row: DraftInput): void {
  getDb()
    .query(
      `INSERT INTO draft (
         id, account_id, to_json, cc_json, bcc_json, subject, body, html,
         attachments_json, in_reply_to, references_json, message_id,
         server_message_id, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         account_id = excluded.account_id,
         to_json = excluded.to_json,
         cc_json = excluded.cc_json,
         bcc_json = excluded.bcc_json,
         subject = excluded.subject,
         body = excluded.body,
         html = excluded.html,
         attachments_json = excluded.attachments_json,
         in_reply_to = excluded.in_reply_to,
         references_json = excluded.references_json,
         message_id = excluded.message_id,
         server_message_id = excluded.server_message_id,
         updated_at = excluded.updated_at`,
    )
    .run(
      row.id,
      row.accountId,
      JSON.stringify(row.to),
      JSON.stringify(row.cc),
      JSON.stringify(row.bcc),
      row.subject,
      row.text,
      row.html,
      JSON.stringify(row.attachments),
      row.inReplyTo ?? null,
      JSON.stringify(row.references),
      row.messageId ?? null,
      row.serverMessageId ?? null,
      new Date().toISOString(),
    );
}

export function getDraft(id: string): DraftRow | null {
  return (getDb().query("SELECT * FROM draft WHERE id = ?").get(id) as DraftRow) ?? null;
}

export function listDrafts(): DraftRow[] {
  return getDb()
    .query("SELECT * FROM draft ORDER BY updated_at DESC")
    .all() as DraftRow[];
}

export function deleteDraft(id: string): void {
  getDb().query("DELETE FROM draft WHERE id = ?").run(id);
}

export function updateDraftServerLink(
  id: string,
  messageId: string,
  serverMessageId: number | null,
): void {
  const db = getDb();
  db.transaction(() => {
    // A server draft has at most one local working copy; opening it in a new
    // compose window must not leave older rows linked to the same message.
    if (serverMessageId != null) {
      db.query("DELETE FROM draft WHERE server_message_id = ? AND id <> ?").run(
        serverMessageId,
        id,
      );
    }
    db.query("UPDATE draft SET message_id = ?, server_message_id = ? WHERE id = ?").run(
      messageId,
      serverMessageId,
      id,
    );
  })();
}

export function getDraftByServerMessageId(serverMessageId: number): DraftRow | null {
  return (
    (getDb()
      .query(
        "SELECT * FROM draft WHERE server_message_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1",
      )
      .get(serverMessageId) as DraftRow) ?? null
  );
}

export function deleteDraftsByServerMessageId(serverMessageId: number): void {
  getDb().query("DELETE FROM draft WHERE server_message_id = ?").run(serverMessageId);
}

export function listUnsyncedDrafts(accountId?: string): DraftRow[] {
  return (
    accountId
      ? getDb()
          .query(
            "SELECT * FROM draft WHERE server_message_id IS NULL AND account_id = ? ORDER BY updated_at ASC",
          )
          .all(accountId)
      : getDb()
          .query(
            "SELECT * FROM draft WHERE server_message_id IS NULL ORDER BY updated_at ASC",
          )
          .all()
  ) as DraftRow[];
}

// --------------------------------------------------------------------- kv

export function kvGet(key: string): string | null {
  const row = getDb().query("SELECT value FROM kv WHERE key = ?").get(key) as {
    value: string;
  } | null;
  return row?.value ?? null;
}

export function kvSet(key: string, value: string): void {
  getDb()
    .query("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, value);
}

export function kvDelete(key: string): void {
  getDb().query("DELETE FROM kv WHERE key = ?").run(key);
}
