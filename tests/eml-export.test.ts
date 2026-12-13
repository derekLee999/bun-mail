import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { ingestMessage } from "../src/imap/sync.ts";
import { MAX_BATCH_THREADS } from "../shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-eml-"));
const inbox = "INBOX";
let nextUid = 1;

function store(subject: string, at: Date, inReplyTo?: string): number {
  return ingestMessage({
    accountId: "acc",
    mailboxPath: inbox,
    role: "inbox",
    uidValidity: 9,
    msg: {
      uid: nextUid++,
      size: 2048,
      flags: new Set<string>(),
      internalDate: at,
      envelope: {
        subject,
        messageId: `<m${nextUid}@example.com>`,
        ...(inReplyTo ? { inReplyTo } : {}),
        from: [{ name: "Sender", address: "sender@example.com" }],
        to: [{ address: "code@example.com" }],
      },
    },
  });
}

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: "acc",
    email: "code@example.com",
    display_name: "code",
    provider: "imap",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
  repo.replaceMailboxes("acc", [
    { path: inbox, name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
  ]);
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("messages behind an export", () => {
  let firstThread = 0;
  let secondThread = 0;

  test("groups a reply under the conversation it answers", () => {
    const original = store("验证码 482913", new Date(Date.now() - 60 * 60 * 1000));
    const reply = store(
      "Re: 验证码 482913",
      new Date(Date.now() - 30 * 60 * 1000),
      "<m2@example.com>",
    );
    firstThread = repo.getMessageRow(original)!.thread_id;
    expect(repo.getMessageRow(reply)!.thread_id).toBe(firstThread);

    secondThread = repo.getMessageRow(store("独立的一封", new Date()))!.thread_id;
    expect(secondThread).not.toBe(firstThread);

    expect(repo.listMessagesForThreads([firstThread])).toHaveLength(2);
    expect(repo.listMessagesForThreads([firstThread, secondThread])).toHaveLength(3);
  });

  test("lists every message newest first", () => {
    const rows = repo.listMessagesForThreads([firstThread, secondThread]);
    expect(rows).toHaveLength(3);
    const dates = rows.map((row) => row.sort_date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  test("an empty selection lists nothing", () => {
    expect(repo.listMessagesForThreads([])).toEqual([]);
  });

  test("the batch ceiling counts conversations", () => {
    expect(MAX_BATCH_THREADS).toBe(50);
    // A conversation costs one slot however many messages it holds.
    expect(repo.listMessagesForThreads([firstThread]).length).toBeGreaterThan(1);
  });
});
