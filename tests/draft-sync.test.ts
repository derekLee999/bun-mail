import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { AccountRuntime } from "../src/imap/manager.ts";
import { ingestMessage } from "../src/imap/sync.ts";
import { buildMessage } from "../src/smtp/mime.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-draft-"));
const accountId = crypto.randomUUID();
const draftsPath = "草稿箱";

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "me@example.com",
    display_name: "我",
    provider: "163",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
  repo.replaceMailboxes(accountId, [
    { path: "INBOX", name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
    { path: "已发送", name: "已发送", role: "sent", delimiter: "/", subscribed: true },
    { path: draftsPath, name: "草稿箱", role: "drafts", delimiter: "/", subscribed: true },
    { path: "已删除", name: "已删除", role: "trash", delimiter: "/", subscribed: true },
  ]);
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

interface DraftCall {
  path: string;
  flags: string[];
}

function makeClient(nextUid = 70) {
  const calls: {
    append: DraftCall[];
    deleted: number[];
    opened: string[];
    locks: string[];
  } = { append: [], deleted: [], opened: [], locks: [] };
  let mailbox: { path: string; uidValidity: number; exists: number } = {
    path: "INBOX",
    uidValidity: 42,
    exists: 0,
  };
  const client = {
    get mailbox() {
      return mailbox;
    },
    async getMailboxLock(path: string) {
      calls.locks.push(path);
      mailbox = { path, uidValidity: 42, exists: 0 };
      return { release() {} };
    },
    async append(path: string, _content: Buffer, flags: string[]) {
      calls.append.push({ path, flags });
      return {
        destination: path,
        uid: nextUid++,
        uidValidity: 42n,
        seq: 1,
      };
    },
    async search() {
      return [];
    },
    async messageDelete(uid: number) {
      calls.deleted.push(uid);
      return true;
    },
    async mailboxOpen(path: string) {
      calls.opened.push(path);
      mailbox = { path, uidValidity: 42, exists: 0 };
      return mailbox;
    },
  };
  return { client, calls };
}

function buildDraft(subject: string, text: string, messageId: string) {
  return buildMessage({
    from: { name: "我", address: "me@example.com" },
    to: ["you@example.com"],
    cc: [],
    bcc: ["secret@example.com"],
    subject,
    html: `<p>${text}</p>`,
    text,
    inReplyTo: null,
    references: [],
    messageId,
    draft: true,
  });
}

describe("draft MIME", () => {
  test("allows an empty recipient list and keeps Bcc", () => {
    const built = buildMessage({
      from: { address: "me@example.com" },
      to: [],
      bcc: ["secret@example.com"],
      subject: "",
      text: "还没有收件人",
      draft: true,
    });
    expect(built.raw).toContain("Bcc: secret@example.com");
    expect(built.raw).toContain(
      "To: undisclosed-recipients:;",
    );
  });

  test("normal messages still require a recipient and hide Bcc", () => {
    expect(() =>
      buildMessage({
        from: { address: "me@example.com" },
        to: [],
        subject: "x",
        text: "x",
      }),
    ).toThrow("send.recipient_required");

    const sent = buildMessage({
      from: { address: "me@example.com" },
      to: ["you@example.com"],
      bcc: ["secret@example.com"],
      subject: "x",
      text: "x",
    });
    expect(sent.raw).not.toContain("Bcc:");
  });
});

describe("server draft sync", () => {
  test("appends a draft and replaces the previous copy", async () => {
    const { client, calls } = makeClient(70);
    const runtime = new AccountRuntime(
      repo.getAccountRow(accountId)!,
      () => {},
    );
    runtime.client = client as never;

    const firstRaw = buildDraft("草稿", "111", "<draft-1@example.com>");
    const first = await runtime.saveDraft({
      raw: firstRaw.raw,
      messageId: firstRaw.messageId,
      subject: firstRaw.subject,
      text: "111",
      html: "<p>111</p>",
      from: { name: "我", address: "me@example.com" },
      to: ["you@example.com"],
      cc: [],
      inReplyTo: null,
      references: [],
      previousMessageId: null,
      date: new Date("2026-12-02T10:00:00Z"),
    });

    expect(first.messageId).toBeGreaterThan(0);
    expect(calls.append.length).toBe(1);
    expect(calls.append[0].path).toBe(draftsPath);
    expect(calls.append[0].flags).toContain("\\Draft");
    expect(calls.opened).toContain("INBOX");

    const firstRow = repo.getMessageRow(first.messageId);
    expect(firstRow?.mailbox_path).toBe(draftsPath);
    expect(firstRow?.is_draft).toBe(1);
    expect(firstRow?.subject).toBe("草稿");
    expect(firstRow?.snippet).toBe("111");

    const secondRaw = buildDraft("草稿", "222", "<draft-1@example.com>");
    const second = await runtime.saveDraft({
      raw: secondRaw.raw,
      messageId: secondRaw.messageId,
      subject: secondRaw.subject,
      text: "222",
      html: "<p>222</p>",
      from: { name: "我", address: "me@example.com" },
      to: ["you@example.com"],
      cc: [],
      inReplyTo: null,
      references: [],
      previousMessageId: first.messageId,
      date: new Date("2026-12-02T10:01:00Z"),
    });

    // IMAP has no update: a second save appends a new copy and removes the
    // old UID, while both copies share one local thread.
    expect(calls.append.length).toBe(2);
    expect(calls.deleted).toEqual([70]);
    expect(repo.getMessageRow(first.messageId)).toBeNull();
    const secondRow = repo.getMessageRow(second.messageId);
    expect(secondRow?.snippet).toBe("222");
    expect(secondRow?.thread_id).toBe(first.threadId);

    const drafts = repo
      .listMessagesByThread(second.threadId)
      .filter((row) => row.mailbox_path === draftsPath);
    expect(drafts.length).toBe(1);
  });
});

describe("draft deletion", () => {
  test("clears a local row when the server UID is already gone", async () => {
    const staleId = ingestMessage({
      accountId,
      mailboxPath: draftsPath,
      role: "drafts",
      uidValidity: 42,
      msg: {
        uid: 91,
        size: 100,
        flags: new Set(["\Seen", "\Draft"]),
        internalDate: new Date("2026-12-02T10:02:00Z"),
        envelope: {
          subject: "服务器已不存在的草稿",
          messageId: "<draft-stale@example.com>",
          from: [{ name: "我", address: "me@example.com" }],
          to: [{ address: "you@example.com" }],
        },
      },
    });
    expect(repo.getMessageRow(staleId)).not.toBeNull();

    const deleted: number[] = [];
    const client = {
      mailbox: { path: draftsPath, uidValidity: 42, exists: 1 },
      getMailboxLock: async () => ({ release() {} }),
      fetchOne: async () => false,
      messageDelete: async (uid: number) => {
        deleted.push(uid);
        return true;
      },
      mailboxOpen: async (path: string) => ({
        path,
        uidValidity: 42,
        exists: 0,
      }),
    };
    const runtime = new AccountRuntime(repo.getAccountRow(accountId)!, () => {});
    runtime.client = client as never;

    await runtime.deleteDraftMessage(staleId);

    expect(repo.getMessageRow(staleId)).toBeNull();
    expect(deleted).toEqual([]);
  });
});

describe("local draft links", () => {
  test("tracks the server copy and clears it when the draft is deleted", () => {
    repo.saveDraft({
      id: "local-draft",
      accountId,
      to: ["you@example.com"],
      cc: [],
      bcc: [],
      subject: "本地草稿",
      text: "hi",
      html: "<p>hi</p>",
      attachments: [],
      inReplyTo: null,
      references: [],
      messageId: "<draft-local@example.com>",
      serverMessageId: null,
    });
    expect(repo.listUnsyncedDrafts(accountId).some((row) => row.id === "local-draft")).toBe(true);

    repo.updateDraftServerLink("local-draft", "<draft-local@example.com>", 12345);
    expect(repo.listUnsyncedDrafts(accountId).some((row) => row.id === "local-draft")).toBe(false);
    expect(repo.getDraftByServerMessageId(12345)?.id).toBe("local-draft");

    // Two local rows may have been linked to the same server draft by older
    // builds; a later save keeps one working copy and returns the newest.
    repo.saveDraft({
      id: "local-draft-2",
      accountId,
      to: ["you@example.com"],
      cc: [],
      bcc: [],
      subject: "本地草稿 2",
      text: "newer",
      html: "<p>newer</p>",
      attachments: [],
      inReplyTo: null,
      references: [],
      messageId: "<draft-local-2@example.com>",
      serverMessageId: 12345,
    });
    expect(repo.getDraftByServerMessageId(12345)?.id).toBe("local-draft-2");
    repo.updateDraftServerLink("local-draft-2", "<draft-local-2@example.com>", 12345);
    expect(repo.getDraft("local-draft")).toBeNull();
    expect(repo.getDraftByServerMessageId(12345)?.id).toBe("local-draft-2");

    repo.deleteDraftsByServerMessageId(12345);
    expect(repo.getDraft("local-draft-2")).toBeNull();
  });
});