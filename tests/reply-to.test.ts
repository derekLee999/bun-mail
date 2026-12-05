import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, getDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { AccountRuntime } from "../src/imap/manager.ts";
import { ingestMessage } from "../src/imap/sync.ts";
import { decodeEncodedWords } from "../src/util.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-reply-to-"));
const accountId = crypto.randomUUID();

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "reply-to@example.com",
    display_name: "Reply To",
    provider: "163",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

let nextUid = 1;

function ingest(msg: Parameters<typeof ingestMessage>[0]["msg"]) {
  return ingestMessage({
    accountId,
    mailboxPath: "INBOX",
    role: "inbox",
    uidValidity: 31,
    msg,
  });
}

describe("Reply-To and \\Answered", () => {
  test("stores the Reply-To addresses from the envelope", () => {
    const id = ingest({
      uid: nextUid++,
      size: 100,
      flags: new Set<string>(),
      internalDate: new Date("2026-12-05T08:00:00Z"),
      envelope: {
        subject: "请回复到工单",
        messageId: "<ticket-1@example.com>",
        from: [{ name: "客服", address: "support@example.com" }],
        to: [{ address: "reply-to@example.com" }],
        replyTo: [{ name: "工单系统", address: "ticket@example.com" }],
      },
    });
    const row = repo.getMessageRow(id)!;
    expect(JSON.parse(row.reply_to_json)).toEqual([
      { name: "工单系统", address: "ticket@example.com" },
    ]);
  });

  test("falls back to the raw Reply-To header", () => {
    const id = ingest({
      uid: nextUid++,
      size: 100,
      flags: new Set<string>(),
      internalDate: new Date("2026-12-05T08:10:00Z"),
      headers: Buffer.from(
        "Message-ID: <ticket-2@example.com>\r\n" +
          "Reply-To: Team <team@example.com>, second@example.com\r\n",
      ),
    });
    const row = repo.getMessageRow(id)!;
    expect(JSON.parse(row.reply_to_json)).toEqual([
      { name: "Team", address: "team@example.com" },
      { address: "second@example.com" },
    ]);
  });

  test("decodes encoded words in a raw header", () => {
    // A header read from the server is not decoded the way the IMAP envelope is.
    const id = ingest({
      uid: nextUid++,
      size: 100,
      flags: new Set<string>(),
      internalDate: new Date("2026-12-05T08:15:00Z"),
      headers: Buffer.from(
        "Message-ID: <ticket-encoded@example.com>\r\n" +
          "Reply-To: =?UTF-8?B?5bel5Y2V57O757uf?= <ticket@example.com>\r\n",
      ),
    });
    expect(JSON.parse(repo.getMessageRow(id)!.reply_to_json)).toEqual([
      { name: "工单系统", address: "ticket@example.com" },
    ]);
    expect(decodeEncodedWords("=?UTF-8?Q?Re=3A_=E5=B7=A5=E5=8D=95?=")).toBe("Re: 工单");
    expect(decodeEncodedWords("plain text")).toBe("plain text");
  });

  test("keeps the stored addresses when a later fetch brings no Reply-To", () => {
    const uid = nextUid++;
    const first = ingest({
      uid,
      size: 100,
      flags: new Set<string>(),
      internalDate: new Date("2026-12-05T08:20:00Z"),
      envelope: {
        subject: "再同步",
        messageId: "<ticket-3@example.com>",
        from: [{ address: "support@example.com" }],
        replyTo: [{ address: "ticket@example.com" }],
      },
    });
    const second = ingest({
      uid,
      size: 100,
      flags: new Set(["\\Seen"]),
      internalDate: new Date("2026-12-05T08:20:00Z"),
      envelope: {
        subject: "再同步",
        messageId: "<ticket-3@example.com>",
        from: [{ address: "support@example.com" }],
      },
    });
    expect(second).toBe(first);
    const row = repo.getMessageRow(first)!;
    expect(JSON.parse(row.reply_to_json)).toEqual([{ address: "ticket@example.com" }]);
    expect(row.is_unread).toBe(0);
  });

  test("records the server's \\Answered flag", () => {
    const id = ingest({
      uid: nextUid++,
      size: 100,
      flags: new Set(["\\Seen", "\\Answered"]),
      internalDate: new Date("2026-12-05T08:30:00Z"),
      envelope: {
        subject: "已回复",
        messageId: "<answered@example.com>",
        from: [{ address: "someone@example.com" }],
      },
    });
    expect(repo.getMessageRow(id)!.is_answered).toBe(1);

    const plain = ingest({
      uid: nextUid++,
      size: 100,
      flags: new Set(["\\Seen"]),
      internalDate: new Date("2026-12-05T08:40:00Z"),
      envelope: {
        subject: "未回复",
        messageId: "<plain@example.com>",
        from: [{ address: "someone@example.com" }],
      },
    });
    expect(repo.getMessageRow(plain)!.is_answered).toBe(0);
  });

  test("reads Reply-To from the server for mail stored without it", async () => {
    const id = ingest({
      uid: nextUid++,
      size: 100,
      flags: new Set<string>(),
      internalDate: new Date("2026-12-05T08:50:00Z"),
      envelope: {
        subject: "旧邮件",
        messageId: "<stored-before@example.com>",
        from: [{ address: "newsletter@example.com" }],
      },
    });
    // Mail stored before the header was kept: the server has not been asked.
    getDb().query("UPDATE message SET reply_to_checked = 0 WHERE id = ?").run(id);
    let fetches = 0;
    const runtime = new AccountRuntime(repo.getAccountRow(accountId)!, () => {});
    runtime.client = {
      mailbox: { path: "INBOX", uidValidity: 31 },
      async getMailboxLock(path: string) {
        return { path, release() {} };
      },
      async mailboxOpen() {},
      async fetchOne() {
        fetches += 1;
        return { headers: Buffer.from("Reply-To: Desk <desk@example.com>\r\n") };
      },
    } as never;

    const first = await runtime.replyTo(id);
    expect(first).toEqual([{ name: "Desk", address: "desk@example.com" }]);
    expect(JSON.parse(repo.getMessageRow(id)!.reply_to_json)).toEqual(first);
    // The header is kept, so replying again does not ask the server twice.
    expect(await runtime.replyTo(id)).toEqual(first);
    expect(fetches).toBe(1);
  });

  test("does not ask the server again for a message that has no Reply-To", async () => {
    const id = ingest({
      uid: nextUid++,
      size: 100,
      flags: new Set<string>(),
      internalDate: new Date("2026-12-05T09:00:00Z"),
      envelope: {
        subject: "没有 Reply-To",
        messageId: "<no-reply-to@example.com>",
        from: [{ address: "newsletter@example.com" }],
      },
    });
    getDb().query("UPDATE message SET reply_to_checked = 0 WHERE id = ?").run(id);
    let fetches = 0;
    const runtime = new AccountRuntime(repo.getAccountRow(accountId)!, () => {});
    runtime.client = {
      mailbox: { path: "INBOX", uidValidity: 31 },
      async getMailboxLock(path: string) {
        return { path, release() {} };
      },
      async mailboxOpen() {},
      async fetchOne() {
        fetches += 1;
        return { headers: Buffer.from("Subject: 没有 Reply-To\r\n") };
      },
    } as never;

    expect(await runtime.replyTo(id)).toEqual([]);
    expect(await runtime.replyTo(id)).toEqual([]);
    expect(fetches).toBe(1);
    expect(repo.getMessageRow(id)!.reply_to_checked).toBe(1);
  });
});
