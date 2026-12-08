import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MailboxRole } from "../shared/types.ts";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { AccountManager, AccountRuntime } from "../src/imap/manager.ts";
import { ingestMessage } from "../src/imap/sync.ts";
import { t } from "../src/i18n.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-move-"));
const accountId = crypto.randomUUID();
const gmailId = crypto.randomUUID();

const inbox = "INBOX";
const sent = "已发送";
const trash = "已删除";
const spam = "垃圾邮件";
const archive = "归档";
const allMail = "[Gmail]/All Mail";

const validity: Record<string, number> = {
  [inbox]: 51,
  [sent]: 51,
  [trash]: 53,
  [spam]: 54,
  [archive]: 55,
  [allMail]: 56,
};

interface Call {
  op: "lock" | "move" | "flags-add" | "flags-remove" | "delete" | "search" | "create";
  uid?: number | number[];
  flags?: string[];
  path?: string;
}

function fakeClient(config: {
  calls: Call[];
  /** Overrides the UIDPLUS answer of a move. */
  move?: (uid: number, destination: string) => unknown;
  search?: () => number[];
}) {
  let nextUid = 5_000;
  const client = {
    mailbox: { path: inbox, uidValidity: validity[inbox], exists: 0 },
    capabilities: new Set<string>(),
    async getMailboxLock(path: string) {
      config.calls.push({ op: "lock", path });
      client.mailbox = { path, uidValidity: validity[path] ?? 1, exists: 0 };
      return { path, release() {} };
    },
    async mailboxOpen(path: string) {
      client.mailbox = { path, uidValidity: validity[path] ?? 1, exists: 0 };
    },
    async fetchOne() {
      return true;
    },
    async messageMove(uid: number, destination: string) {
      config.calls.push({ op: "move", uid, path: destination });
      if (config.move) return config.move(uid, destination);
      return {
        path: client.mailbox.path,
        destination,
        uidValidity: BigInt(validity[destination] ?? 1),
        uidMap: new Map([[uid, nextUid++]]),
      };
    },
    async messageFlagsAdd(uid: number | number[], flags: string[]) {
      config.calls.push({ op: "flags-add", uid, flags });
      return true;
    },
    async messageFlagsRemove(uid: number | number[], flags: string[]) {
      config.calls.push({ op: "flags-remove", uid, flags });
      return true;
    },
    async messageDelete(uid: number | number[]) {
      config.calls.push({ op: "delete", uid });
      return true;
    },
    async search() {
      config.calls.push({ op: "search" });
      return config.search?.() ?? [];
    },
    fetch: async function* () {},
  };
  return client;
}

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "mover@163.com",
    display_name: "Mover",
    provider: "163",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
  repo.replaceMailboxes(accountId, [
    { path: inbox, name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
    { path: sent, name: "已发送", role: "sent", delimiter: "/", subscribed: true },
    { path: trash, name: "已删除", role: "trash", delimiter: "/", subscribed: true },
    { path: spam, name: "垃圾邮件", role: "spam", delimiter: "/", subscribed: true },
    { path: archive, name: "归档", role: "archive", delimiter: "/", subscribed: true },
  ]);
  repo.insertAccount({
    id: gmailId,
    email: "mover@gmail.com",
    display_name: "Gmail",
    provider: "gmail",
    color: "#d93a3a",
    sort_order: 1,
    created_at: new Date().toISOString(),
  });
  repo.replaceMailboxes(gmailId, [
    { path: inbox, name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
    { path: allMail, name: "所有邮件", role: "all", delimiter: "/", subscribed: true },
  ]);
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

let nextUid = 1;

function ingest(input: {
  account?: string;
  path: string;
  role: MailboxRole;
  subject: string;
  inReplyTo?: string;
  draft?: boolean;
}) {
  const uid = nextUid++;
  const messageId = `<move-${uid}@example.com>`;
  const id = ingestMessage({
    accountId: input.account ?? accountId,
    mailboxPath: input.path,
    role: input.role,
    uidValidity: validity[input.path] ?? 51,
    msg: {
      uid,
      size: 100,
      flags: new Set(input.draft ? ["\\Seen", "\\Draft"] : []),
      internalDate: new Date("2026-12-05T08:00:00Z"),
      envelope: {
        subject: input.subject,
        messageId,
        inReplyTo: input.inReplyTo,
        from: [{ address: "sender@example.com" }],
        to: [{ address: "mover@163.com" }],
      },
    },
  });
  const row = repo.getMessageRow(id)!;
  return { id, uid, threadId: row.thread_id, messageId };
}

function makeRuntime(account = accountId, client = fakeClient({ calls: [] })) {
  const events: Array<Record<string, unknown>> = [];
  const runtime = new AccountRuntime(
    repo.getAccountRow(account)!,
    (event) => events.push(event),
  );
  runtime.client = client as never;
  return { runtime, client, events };
}

describe("moving mail between folders", () => {
  test("moves only the inbox copy of a conversation to the archive folder", async () => {
    const received = ingest({ path: inbox, role: "inbox", subject: "归档我" });
    const reply = ingest({
      path: sent,
      role: "sent",
      subject: "Re: 归档我",
      inReplyTo: received.messageId,
    });
    expect(reply.threadId).toBe(received.threadId);

    const calls: Call[] = [];
    const { runtime, events } = makeRuntime(accountId, fakeClient({ calls }));
    const result = await runtime.moveThread(received.threadId, "archive", ["inbox"]);

    expect(result).toEqual({ moved: 1, target: archive });
    expect(calls.filter((call) => call.op === "move")).toEqual([
      { op: "move", uid: received.uid, path: archive },
    ]);
    const moved = repo.getMessageRow(received.id)!;
    expect(moved.mailbox_path).toBe(archive);
    expect(moved.uid).toBe(5_000);
    expect(moved.uid_validity).toBe(validity[archive]);
    expect(moved.in_inbox).toBe(0);
    // The sent copy stays where it is.
    expect(repo.getMessageRow(reply.id)!.mailbox_path).toBe(sent);
    const thread = repo.getThreadRow(received.threadId)!;
    expect(thread.in_inbox).toBe(0);
    expect(thread.message_count).toBe(2);
    expect(events.some((event) => event.type === "thread")).toBe(true);
  });

  test("archives into All Mail when the account has no Archive folder", async () => {
    const received = ingest({
      account: gmailId,
      path: inbox,
      role: "inbox",
      subject: "Gmail 归档",
    });
    const { runtime } = makeRuntime(gmailId);
    const result = await runtime.moveThread(received.threadId, "archive");
    expect(result.target).toBe(allMail);
    expect(repo.getMessageRow(received.id)!.mailbox_path).toBe(allMail);
  });

  test("restores only the Trash copy to the inbox", async () => {
    const deleted = ingest({ path: trash, role: "trash", subject: "恢复我" });
    const other = ingest({
      path: inbox,
      role: "inbox",
      subject: "Re: 恢复我",
      inReplyTo: deleted.messageId,
    });
    expect(other.threadId).toBe(deleted.threadId);

    const { runtime } = makeRuntime();
    const result = await runtime.moveThread(deleted.threadId, "inbox", ["trash"]);

    expect(result.moved).toBe(1);
    const restored = repo.getMessageRow(deleted.id)!;
    expect(restored.mailbox_path).toBe(inbox);
    expect(restored.in_inbox).toBe(1);
    expect(restored.is_trash).toBe(0);
    expect(repo.getMessageRow(other.id)!.mailbox_path).toBe(inbox);
    expect(repo.getMessageRow(other.id)!.uid).toBe(other.uid);
  });

  test("marks junk with \\Junk and clears it again", async () => {
    const message = ingest({ path: inbox, role: "inbox", subject: "垃圾" });
    const calls: Call[] = [];
    const { runtime } = makeRuntime(accountId, fakeClient({ calls }));

    await runtime.moveThread(message.threadId, "spam");
    const junked = repo.getMessageRow(message.id)!;
    expect(junked.mailbox_path).toBe(spam);
    expect(junked.is_spam).toBe(1);
    expect(
      calls.find((call) => call.op === "flags-add" && call.flags?.includes("\\Junk")),
    ).toEqual({ op: "flags-add", uid: [junked.uid], flags: ["\\Junk"] });

    calls.length = 0;
    await runtime.moveThread(message.threadId, "inbox");
    const restored = repo.getMessageRow(message.id)!;
    expect(restored.mailbox_path).toBe(inbox);
    expect(restored.is_spam).toBe(0);
    expect(
      calls.find((call) => call.op === "flags-remove" && call.flags?.includes("\\Junk")),
    ).toEqual({ op: "flags-remove", uid: [restored.uid], flags: ["\\Junk"] });
  });

  test("locates the copy by Message-ID when the server has no UIDPLUS", async () => {
    const message = ingest({ path: inbox, role: "inbox", subject: "没有 UIDPLUS" });
    const calls: Call[] = [];
    const { runtime } = makeRuntime(
      accountId,
      fakeClient({
        calls,
        move: () => ({ path: inbox, destination: archive }),
        search: () => [777],
      }),
    );
    const result = await runtime.moveThread(message.threadId, "archive");

    expect(result.moved).toBe(1);
    expect(calls.some((call) => call.op === "search")).toBe(true);
    const moved = repo.getMessageRow(message.id)!;
    expect(moved.mailbox_path).toBe(archive);
    expect(moved.uid).toBe(777);
  });

  test("drops a copy it cannot locate instead of showing it in the wrong folder", async () => {
    const message = ingest({ path: inbox, role: "inbox", subject: "找不到副本" });
    const calls: Call[] = [];
    const { runtime } = makeRuntime(
      accountId,
      fakeClient({
        calls,
        move: () => ({ path: inbox, destination: archive }),
        search: () => [],
      }),
    );
    const result = await runtime.moveThread(message.threadId, "archive");

    expect(result.moved).toBe(0);
    expect(repo.getMessageRow(message.id)).toBeNull();
    // The folder is synced afterwards so the moved copy comes back.
    expect(calls.some((call) => call.op === "lock" && call.path === archive)).toBe(true);
  });

  test("refuses a folder the account does not have", async () => {
    const message = ingest({ path: inbox, role: "inbox", subject: "无处可去" });
    const gmailMessage = ingest({
      account: gmailId,
      path: inbox,
      role: "inbox",
      subject: "Gmail 没有垃圾箱",
    });
    const { runtime } = makeRuntime();
    const { runtime: gmailRuntime } = makeRuntime(gmailId);
    await expect(runtime.moveThread(message.threadId, "不存在")).rejects.toThrow(
      "mailbox.move_target_not_found",
    );
    await expect(gmailRuntime.moveThread(gmailMessage.threadId, "spam")).rejects.toThrow(
      "mailbox.role_missing",
    );
    expect(repo.getMessageRow(message.id)!.mailbox_path).toBe(inbox);
    expect(repo.getMessageRow(gmailMessage.id)!.mailbox_path).toBe(inbox);
  });

  test("creates an Archive folder on an account that has nowhere to archive into", async () => {
    const plainId = crypto.randomUUID();
    repo.insertAccount({
      id: plainId,
      email: "no-archive@163.com",
      display_name: "No Archive",
      provider: "163",
      color: "#2f5fd0",
      sort_order: 2,
      created_at: new Date().toISOString(),
    });
    repo.replaceMailboxes(plainId, [
      { path: inbox, name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
      { path: trash, name: "已删除", role: "trash", delimiter: "/", subscribed: true },
    ]);
    const message = ingest({ account: plainId, path: inbox, role: "inbox", subject: "要归档" });

    const calls: Call[] = [];
    const base = fakeClient({ calls });
    // The folder is created under the name of the sidecar's language.
    const archiveName = t("server.mailbox.archive");
    const client = {
      ...base,
      async mailboxCreate(path: string) {
        calls.push({ op: "create", path });
        return { path, created: true };
      },
      async list() {
        return [
          { path: inbox, name: "收件箱", delimiter: "/", flags: new Set<string>(), subscribed: true },
          { path: trash, name: "已删除", delimiter: "/", flags: new Set<string>(), subscribed: true },
          { path: archiveName, name: archiveName, delimiter: "/", flags: new Set<string>(), subscribed: true },
        ];
      },
    };
    const events: Array<Record<string, unknown>> = [];
    const runtime = new AccountRuntime(repo.getAccountRow(plainId)!, (event) => events.push(event));
    runtime.client = client as never;

    const result = await runtime.moveThread(message.threadId, "archive");

    expect(calls.find((call) => call.op === "create")).toEqual({ op: "create", path: archiveName });
    expect(result.target).toBe(archiveName);
    expect(repo.getMessageRow(message.id)!.mailbox_path).toBe(archiveName);
    expect(repo.getMailboxRow(plainId, archiveName)?.role).toBe("archive");
    // A second archive reuses the folder instead of creating another one.
    calls.length = 0;
    const another = ingest({ account: plainId, path: inbox, role: "inbox", subject: "再归档" });
    await runtime.moveThread(another.threadId, "archive");
    expect(calls.some((call) => call.op === "create")).toBe(false);
  });

  test("moves a single message and refuses a draft", async () => {
    const message = ingest({ path: inbox, role: "inbox", subject: "单封移动" });
    const draft = ingest({ path: "草稿箱", role: "drafts", subject: "草稿", draft: true });
    const { runtime } = makeRuntime();

    const result = await runtime.moveMessage(message.id, archive);
    expect(result.moved).toBe(1);
    expect(repo.getMessageRow(message.id)!.mailbox_path).toBe(archive);
    await expect(runtime.moveMessage(draft.id, archive)).rejects.toThrow("draft.not_movable");
    expect(repo.getMessageRow(draft.id)!.mailbox_path).toBe("草稿箱");
  });

  test("marks a replied message answered", async () => {
    const message = ingest({ path: inbox, role: "inbox", subject: "回复标记" });
    const calls: Call[] = [];
    const { runtime, events } = makeRuntime(accountId, fakeClient({ calls }));

    await runtime.setAnswered(message.id);
    expect(repo.getMessageRow(message.id)!.is_answered).toBe(1);
    expect(calls.find((call) => call.op === "flags-add")).toEqual({
      op: "flags-add",
      uid: message.uid,
      flags: ["\\Answered"],
    });
    expect(events.some((event) => event.origin === "flags")).toBe(true);
  });

  test("empties the Trash folder and refuses other folders", async () => {
    const first = ingest({ path: trash, role: "trash", subject: "清空 1" });
    const second = ingest({ path: trash, role: "trash", subject: "清空 2" });
    const kept = ingest({ path: inbox, role: "inbox", subject: "保留" });
    const calls: Call[] = [];
    const { runtime, events } = makeRuntime(accountId, fakeClient({ calls }));

    await expect(runtime.emptyMailbox(inbox)).rejects.toThrow("mailbox.empty_unsupported");
    const deleted = await runtime.emptyMailbox(trash);

    expect(deleted).toBe(2);
    expect(calls.filter((call) => call.op === "delete")).toEqual([
      { op: "delete", uid: [first.uid, second.uid] },
    ]);
    expect(repo.getMessageRow(first.id)).toBeNull();
    expect(repo.getMessageRow(second.id)).toBeNull();
    expect(repo.getMessageRow(kept.id)).not.toBeNull();
    expect(events.some((event) => event.type === "mail")).toBe(true);
  });

  test("a flag change the server reports without a UID triggers a reconciliation", async () => {
    const message = ingest({ path: inbox, role: "inbox", subject: "别的客户端改了标志" });
    const { runtime } = makeRuntime();
    const calls: Call[] = [];
    runtime.client = {
      mailbox: { path: inbox, uidValidity: validity[inbox], exists: 1 },
      capabilities: new Set<string>(),
      async getMailboxLock(path: string) {
        calls.push({ op: "lock", path });
        return { path, release() {} };
      },
      async mailboxOpen() {},
      async search() {
        return [message.uid];
      },
      fetch: async function* (range: string | number[]) {
        for (const uid of Array.isArray(range) ? range : [message.uid]) {
          yield { uid, flags: new Set(["\\Seen", "\\Answered"]) };
        }
      },
    } as never;
    repo.upsertMailboxState({
      accountId,
      path: inbox,
      uidValidity: validity[inbox],
      uidNext: 100,
      windowStart: 1,
      highestModSeq: 0,
      existsCount: 1,
      lastSyncedAt: new Date().toISOString(),
    });

    // The watcher is private; reaching it the way the event handler does is
    // what this test is about.
    const watchers = runtime as unknown as {
      handleFlags(client: unknown, data: { path: string; flags?: Set<string> }): void;
      syncMailbox(path: string, limit?: number, options?: { reconcile?: boolean }): Promise<unknown>;
    };
    watchers.syncMailbox = ((path: string, _limit?: number, options?: { reconcile?: boolean }) => {
      calls.push({ op: "search", path: `${path}:${options?.reconcile === true}` });
      return Promise.resolve({});
    }) as typeof watchers.syncMailbox;
    watchers.handleFlags(runtime.client, { path: inbox, flags: new Set(["\\Seen"]) });

    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(calls.some((call) => call.op === "search" && call.path === `${inbox}:true`)).toBe(true);
  });

  test("a batch reports every conversation on its own", async () => {
    const mine = ingest({ path: inbox, role: "inbox", subject: "批量已读" });
    const theirs = ingest({
      account: gmailId,
      path: inbox,
      role: "inbox",
      subject: "别的账号",
    });
    const manager = new AccountManager(() => {});
    const { runtime } = makeRuntime(accountId);
    (manager as unknown as { runtimes: Map<string, AccountRuntime> }).runtimes.set(
      accountId,
      runtime,
    );

    const results = await manager.batchThreads([mine.threadId, theirs.threadId, 999_999], "read");

    expect(results).toHaveLength(3);
    expect(results[0]).toEqual({ threadId: mine.threadId, ok: true });
    expect(results[1].ok).toBe(false);
    expect(results[1].error?.code).toBe("accounts.not_running");
    expect(results[2]).toEqual({
      threadId: 999_999,
      ok: false,
      error: { code: "thread.not_found" },
    });
    expect(repo.getMessageRow(mine.id)!.is_unread).toBe(0);
  });
});
