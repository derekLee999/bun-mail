import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, getDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-index-"));
const accountId = crypto.randomUUID();

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "me@example.com",
    display_name: "Test",
    provider: "gmail",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("folder view index", () => {
  test("the message table carries the folder/thread index", () => {
    const rows = getDb()
      .query("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'message'")
      .all() as Array<{ name: string }>;
    const names = rows.map((row) => row.name);
    expect(names).toContain("message_mailbox_thread");
  });

  test("the folder view looks the messages up through that index", () => {
    // Without the index SQLite finds the folder and then compares thread_id
    // row by row, which grows with the size of the mailbox.
    const plan = getDb()
      .query(
        `EXPLAIN QUERY PLAN
         SELECT t.id FROM thread t
         WHERE EXISTS (
           SELECT 1 FROM message m
           WHERE m.thread_id = t.id AND m.account_id = ? AND m.mailbox_path = ?
         )`,
      )
      .all(accountId, "INBOX") as Array<{ detail: string }>;
    const details = plan.map((row) => row.detail).join(" | ");
    expect(details).toContain("message_mailbox_thread");
  });

  test("the folder view still returns the conversations of that folder", () => {
    const threadId = repo.createThread({
      accountId,
      subject: "Index test",
      snippet: "",
      date: "2026-01-01T00:00:00.000Z",
    });
    repo.upsertMessage({
      accountId,
      mailboxPath: "INBOX",
      role: "inbox",
      uid: 4242,
      uidValidity: 7,
      messageId: "<index@example.com>",
      inReplyTo: null,
      references: [],
      threadId,
      subject: "Index test",
      fromName: "Tester",
      fromAddress: "tester@example.com",
      to: [],
      cc: [],
      replyTo: [],
      replyToChecked: true,
      dateSent: null,
      dateReceived: "2026-01-01T00:00:00.000Z",
      sortDate: "2026-01-01T00:00:00.000Z",
      snippet: "",
      size: 10,
      hasAttachment: false,
      isUnread: true,
      isStarred: false,
      isAnswered: false,
      isDraft: false,
      inInbox: true,
      isSent: false,
      isTrash: false,
      isSpam: false,
      bodyState: 0,
      structureJson: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    const { rows } = repo.listThreadRows({
      view: "mailbox",
      accountId,
      mailboxPath: "INBOX",
      q: undefined,
      unreadOnly: false,
      limit: 50,
      offset: 0,
    });
    expect(rows.map((row) => row.id)).toContain(threadId);
  });
});
