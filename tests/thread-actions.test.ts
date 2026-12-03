import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { AccountRuntime } from "../src/imap/manager.ts";
import { ingestMessage } from "../src/imap/sync.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-thread-actions-"));
const accountId = crypto.randomUUID();
const inbox = "INBOX";
const sent = "已发送";
const trash = "已删除";

interface Call {
  op: "flags-add" | "flags-remove" | "move" | "delete";
  uid: number;
  flags?: string[];
  path?: string;
}

function fakeClient() {
  const calls: Call[] = [];
  const client = {
    mailbox: { path: inbox },
    async getMailboxLock(path: string) {
      return { path, release() {} };
    },
    async mailboxOpen() {},
    async fetchOne() {
      return true;
    },
    async messageFlagsAdd(uid: number, flags: string[]) {
      calls.push({ op: "flags-add", uid, flags });
    },
    async messageFlagsRemove(uid: number, flags: string[]) {
      calls.push({ op: "flags-remove", uid, flags });
    },
    async messageMove(uid: number, path: string) {
      calls.push({ op: "move", uid, path });
    },
    async messageDelete(uid: number) {
      calls.push({ op: "delete", uid });
    },
  };
  return { client, calls };
}

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "thread-actions@163.com",
    display_name: "Thread Actions",
    provider: "163",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
  repo.replaceMailboxes(accountId, [
    { path: inbox, name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
    { path: sent, name: "已发送", role: "sent", delimiter: "/", subscribed: true },
    { path: trash, name: "已删除", role: "trash", delimiter: "/", subscribed: true },
  ]);
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

let nextUid = 1;

function ingest(input: {
  path: string;
  role: "inbox" | "sent" | "drafts";
  subject: string;
  seen: boolean;
  inReplyTo?: string;
}) {
  const uid = nextUid++;
  const messageId = `<thread-action-${uid}@example.com>`;
  const id = ingestMessage({
    accountId,
    mailboxPath: input.path,
    role: input.role,
    uidValidity: 11,
    msg: {
      uid,
      size: 100,
      flags: new Set(input.seen ? ["\\Seen"] : []),
      internalDate: new Date("2026-12-03T08:00:00Z"),
      envelope: {
        subject: input.subject,
        messageId,
        inReplyTo: input.inReplyTo,
        from: [{ name: "发件人", address: "sender@example.com" }],
        to: [{ address: "thread-actions@163.com" }],
      },
    },
  });
  const row = repo.getMessageRow(id)!;
  return { id, uid, threadId: row.thread_id, messageId };
}

function makeRuntime() {
  const events: Array<Record<string, unknown>> = [];
  const runtime = new AccountRuntime(
    repo.getAccountRow(accountId)!,
    (event) => events.push(event),
  );
  const { client, calls } = fakeClient();
  runtime.client = client as never;
  return { runtime, calls, events };
}

describe("thread-level list actions", () => {
  test("marks every message in the thread read and unread", async () => {
    const first = ingest({ path: inbox, role: "inbox", subject: "会话", seen: true });
    const reply = ingest({
      path: sent,
      role: "sent",
      subject: "Re: 会话",
      seen: true,
      inReplyTo: first.messageId,
    });
    expect(reply.threadId).toBe(first.threadId);

    const { runtime, calls, events } = makeRuntime();
    await runtime.setThreadFlags(first.threadId, { isUnread: true });

    expect(
      calls.filter(
        (call) => call.op === "flags-remove" && call.flags?.includes("\\Seen"),
      ),
    ).toHaveLength(2);
    expect(repo.getMessageRow(first.id)?.is_unread).toBe(1);
    expect(repo.getMessageRow(reply.id)?.is_unread).toBe(1);
    expect(repo.getThreadRow(first.threadId)?.has_unread).toBe(1);
    const flagEvent = events.find((event) => event.type === "thread");
    expect(flagEvent?.origin).toBe("flags");

    calls.length = 0;
    await runtime.setThreadFlags(first.threadId, { isUnread: false });

    expect(
      calls.filter(
        (call) => call.op === "flags-add" && call.flags?.includes("\\Seen"),
      ),
    ).toHaveLength(2);
    expect(repo.getMessageRow(first.id)?.is_unread).toBe(0);
    expect(repo.getMessageRow(reply.id)?.is_unread).toBe(0);
    expect(repo.getThreadRow(first.threadId)?.has_unread).toBe(0);
  });

  test("moves every message of a conversation to Trash", async () => {
    const received = ingest({ path: inbox, role: "inbox", subject: "要删除", seen: false });
    const sentCopy = ingest({
      path: sent,
      role: "sent",
      subject: "Re: 要删除",
      seen: true,
      inReplyTo: received.messageId,
    });
    expect(sentCopy.threadId).toBe(received.threadId);

    const { runtime, calls, events } = makeRuntime();
    const result = await runtime.deleteThread(received.threadId);

    expect(result.trashed).toBe(true);
    const moves = calls.filter((call) => call.op === "move");
    expect(moves).toHaveLength(2);
    expect(moves.every((call) => call.path === trash)).toBe(true);
    expect(repo.getMessageRow(received.id)).toBeNull();
    expect(repo.getMessageRow(sentCopy.id)).toBeNull();
    expect(repo.getThreadRow(received.threadId)).toBeNull();
    const deletedEvent = events.find((event) => event.type === "thread");
    expect(deletedEvent?.type).toBe("thread");
    expect(deletedEvent?.origin).toBeUndefined();
  });

  test("permanently deletes every message when the Trash action asks for it", async () => {
    const received = ingest({ path: inbox, role: "inbox", subject: "彻底删除", seen: true });
    const sentCopy = ingest({
      path: sent,
      role: "sent",
      subject: "Re: 彻底删除",
      seen: true,
      inReplyTo: received.messageId,
    });
    expect(sentCopy.threadId).toBe(received.threadId);

    const { runtime, calls } = makeRuntime();
    const result = await runtime.deleteThread(received.threadId, { permanent: true });

    expect(result.trashed).toBe(false);
    expect(calls.filter((call) => call.op === "delete")).toHaveLength(2);
    expect(calls.some((call) => call.op === "move")).toBe(false);
    expect(repo.getMessageRow(received.id)).toBeNull();
    expect(repo.getMessageRow(sentCopy.id)).toBeNull();
    expect(repo.getThreadRow(received.threadId)).toBeNull();
  });

  test("deletes permanently when the account has no Trash folder", async () => {
    const noTrashAccount = crypto.randomUUID();
    repo.insertAccount({
      id: noTrashAccount,
      email: "no-trash@163.com",
      display_name: "No Trash",
      provider: "163",
      color: "#2f5fd0",
      sort_order: 1,
      created_at: new Date().toISOString(),
    });
    repo.replaceMailboxes(noTrashAccount, [
      { path: inbox, name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
    ]);

    const id = ingestMessage({
      accountId: noTrashAccount,
      mailboxPath: inbox,
      role: "inbox",
      uidValidity: 12,
      msg: {
        uid: 90,
        size: 100,
        flags: new Set(),
        internalDate: new Date("2026-12-03T08:10:00Z"),
        envelope: {
          subject: "没有垃圾箱",
          messageId: "<no-trash@example.com>",
          from: [{ address: "sender@example.com" }],
          to: [{ address: "no-trash@163.com" }],
        },
      },
    });
    const row = repo.getMessageRow(id)!;

    const events: Array<Record<string, unknown>> = [];
    const runtime = new AccountRuntime(
      repo.getAccountRow(noTrashAccount)!,
      (event) => events.push(event),
    );
    const { client, calls } = fakeClient();
    runtime.client = client as never;

    const result = await runtime.deleteThread(row.thread_id);

    expect(result.trashed).toBe(false);
    expect(calls.filter((call) => call.op === "delete")).toHaveLength(1);
    expect(calls.some((call) => call.op === "move")).toBe(false);
    expect(repo.getMessageRow(id)).toBeNull();
  });

  test("removes a draft instead of moving it to Trash", async () => {
    const draft = ingest({ path: "草稿箱", role: "drafts", subject: "草稿", seen: true });
    const { runtime, calls } = makeRuntime();

    await runtime.deleteThread(draft.threadId);

    expect(calls.filter((call) => call.op === "delete")).toHaveLength(1);
    expect(calls.some((call) => call.op === "move")).toBe(false);
    expect(repo.getMessageRow(draft.id)).toBeNull();
  });
});