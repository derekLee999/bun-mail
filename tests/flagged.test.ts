import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { ingestMessage } from "../src/imap/sync.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-flag-"));
const accountId = crypto.randomUUID();
const inbox = "INBOX";
const sent = "已发送";

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "flag-demo@163.com",
    display_name: "163 邮箱",
    provider: "163",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
  repo.replaceMailboxes(accountId, [
    { path: inbox, name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
    { path: sent, name: "已发送", role: "sent", delimiter: "/", subscribed: true },
  ]);
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

function ingest(input: {
  uid: number;
  path: string;
  role: "inbox" | "sent";
  subject: string;
  flagged: boolean;
}) {
  const id = ingestMessage({
    accountId,
    mailboxPath: input.path,
    role: input.role,
    uidValidity: 7,
    msg: {
      uid: input.uid,
      size: 100,
      flags: new Set(input.flagged ? ["\\Seen", "\\Flagged"] : ["\\Seen"]),
      internalDate: new Date("2026-12-02T10:00:00Z"),
      envelope: {
        subject: input.subject,
        messageId: `<flag-${input.uid}@example.com>`,
        from: [{ name: "李军", address: "sender@example.com" }],
        to: [{ address: "flag-demo@163.com" }],
      },
    },
  });
  const row = repo.getMessageRow(id)!;
  repo.recomputeThread(row.thread_id);
  return { id, threadId: row.thread_id };
}

describe("163 flagged mailbox", () => {
  test("only lists threads with a flagged inbox message", () => {
    const flagged = ingest({
      uid: 1,
      path: inbox,
      role: "inbox",
      subject: "红旗邮件",
      flagged: true,
    });
    ingest({
      uid: 2,
      path: inbox,
      role: "inbox",
      subject: "普通邮件",
      flagged: false,
    });
    const flaggedSent = ingest({
      uid: 3,
      path: sent,
      role: "sent",
      subject: "已发送红旗",
      flagged: true,
    });

    const result = repo.listThreadRows({
      view: "flagged",
      accountId,
      limit: 50,
      offset: 0,
    });
    expect(result.total).toBe(1);
    expect(result.rows[0].id).toBe(flagged.threadId);
    expect(result.rows[0].has_starred).toBe(1);
    expect(result.rows[0].account_provider).toBe("163");

    // A flagged message that only exists in Sent is not a red-flag inbox
    // item and must not leak into the view.
    expect(
      result.rows.some((row) => row.id === flaggedSent.threadId),
    ).toBe(false);
  });

  test("cancelling the flag removes the thread from the view", () => {
    const flagged = repo
      .listMessagesByThread(
        repo.listThreadRows({ view: "flagged", accountId, limit: 50, offset: 0 })
          .rows[0].id,
      )
      .find((row) => row.in_inbox === 1 && row.is_starred === 1);
    expect(flagged).toBeTruthy();

    repo.updateMessageFlags(flagged!.id, { isStarred: false });
    repo.recomputeThread(flagged!.thread_id);

    const result = repo.listThreadRows({
      view: "flagged",
      accountId,
      limit: 50,
      offset: 0,
    });
    expect(result.total).toBe(0);
    expect(result.rows).toEqual([]);
  });
});