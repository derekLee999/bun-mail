import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, getDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { AccountRuntime } from "../src/imap/manager.ts";
import { markAllRead, MarkAllReadError } from "../src/imap/read-all.ts";
import { ingestMessage } from "../src/imap/sync.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-mark-all-read-"));
const inbox = "INBOX";
const spam = "垃圾邮件";
const drafts = "草稿箱";
const trash = "已删除";
const UID_VALIDITY = 11;

let nextUid = 1;

function seedAccount(
  id: string,
  email: string,
  options: { disabled?: boolean } = {},
): void {
  repo.insertAccount({
    id,
    email,
    display_name: email.split("@")[0],
    provider: "163",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
  if (options.disabled) {
    getDb().query("UPDATE account SET disabled = 1 WHERE id = ?").run(id);
  }
  repo.replaceMailboxes(id, [
    { path: inbox, name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
    { path: spam, name: "垃圾邮件", role: "spam", delimiter: "/", subscribed: true },
    { path: drafts, name: "草稿箱", role: "drafts", delimiter: "/", subscribed: true },
    { path: trash, name: "已删除", role: "trash", delimiter: "/", subscribed: true },
  ]);
}

function ingest(input: {
  accountId: string;
  path: string;
  role: "inbox" | "spam" | "drafts" | "trash";
  subject: string;
  seen: boolean;
  inReplyTo?: string;
}) {
  const uid = nextUid++;
  const messageId = `<mark-all-${uid}@example.com>`;
  const id = ingestMessage({
    accountId: input.accountId,
    mailboxPath: input.path,
    role: input.role,
    uidValidity: UID_VALIDITY,
    msg: {
      uid,
      size: 100,
      flags: new Set(input.seen ? ["\\Seen"] : []),
      internalDate: new Date("2026-12-05T00:00:00Z"),
      envelope: {
        subject: input.subject,
        messageId,
        inReplyTo: input.inReplyTo,
        from: [{ name: "发件人", address: "sender@example.com" }],
        to: [{ address: "me@example.com" }],
      },
    },
  });
  const row = repo.getMessageRow(id)!;
  return { id, uid, threadId: row.thread_id, messageId };
}

interface StoreCall {
  path: string;
  uids: number[];
  flags: string[];
  uid: boolean;
  silent: boolean;
}

/** `refuse` makes the store resolve to false the way ImapFlow reports a refusal. */
function fakeClient(uidValidity = UID_VALIDITY, refuse = false) {
  const calls: StoreCall[] = [];
  const client = {
    mailbox: { path: inbox, uidValidity },
    async getMailboxLock(path: string) {
      client.mailbox = { path, uidValidity };
      return { path, release() {} };
    },
    async mailboxOpen() {
      client.mailbox = { path: inbox, uidValidity };
    },
    async messageFlagsAdd(
      range: number | number[],
      flags: string[],
      options?: { uid?: boolean; silent?: boolean },
    ) {
      calls.push({
        path: client.mailbox.path,
        uids: Array.isArray(range) ? range : [range],
        flags,
        uid: Boolean(options?.uid),
        silent: Boolean(options?.silent),
      });
      return !refuse;
    },
    async messageFlagsRemove() {},
  };
  return { client, calls };
}

function makeRuntime(accountId: string, uidValidity = UID_VALIDITY, refuse = false) {
  const events: Array<Record<string, unknown>> = [];
  const runtime = new AccountRuntime(repo.getAccountRow(accountId)!, (event) =>
    events.push(event),
  );
  const { client, calls } = fakeClient(uidValidity, refuse);
  runtime.client = client as never;
  return { runtime, calls, events };
}

beforeAll(() => {
  initDb(join(dir, "mail.db"));
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("markMailboxRead", () => {
  test("marks only the unread mail of the requested folder", async () => {
    const accountId = crypto.randomUUID();
    seedAccount(accountId, "folder-scope@163.com");
    const unreadA = ingest({ accountId, path: inbox, role: "inbox", subject: "未读 A", seen: false });
    const unreadB = ingest({ accountId, path: inbox, role: "inbox", subject: "未读 B", seen: false });
    const read = ingest({ accountId, path: inbox, role: "inbox", subject: "已读", seen: true });
    const junk = ingest({ accountId, path: spam, role: "spam", subject: "垃圾", seen: false });
    const draft = ingest({ accountId, path: drafts, role: "drafts", subject: "草稿", seen: false });

    const { runtime, calls, events } = makeRuntime(accountId);
    const updated = await runtime.markMailboxRead(inbox);

    expect(updated).toBe(2);
    expect(calls).toEqual([
      {
        path: inbox,
        uids: [unreadA.uid, unreadB.uid],
        flags: ["\\Seen"],
        uid: true,
        silent: true,
      },
    ]);
    expect(repo.getMessageRow(unreadA.id)?.is_unread).toBe(0);
    expect(repo.getMessageRow(unreadB.id)?.is_unread).toBe(0);
    expect(repo.getMessageRow(read.id)?.is_unread).toBe(0);
    // Other folders keep their unread mail.
    expect(repo.getMessageRow(junk.id)?.is_unread).toBe(1);
    expect(repo.getMessageRow(draft.id)?.is_unread).toBe(1);
    expect(repo.getThreadRow(unreadA.threadId)?.has_unread).toBe(0);
    expect(repo.getThreadRow(unreadB.threadId)?.has_unread).toBe(0);
    expect(events.filter((event) => event.type === "mail")).toHaveLength(1);
  });

  test("keeps a conversation unread while another folder still has unread mail", async () => {
    const accountId = crypto.randomUUID();
    seedAccount(accountId, "cross-folder@163.com");
    const received = ingest({
      accountId,
      path: inbox,
      role: "inbox",
      subject: "跨文件夹",
      seen: false,
    });
    const junk = ingest({
      accountId,
      path: spam,
      role: "spam",
      subject: "Re: 跨文件夹",
      seen: false,
      inReplyTo: received.messageId,
    });
    expect(junk.threadId).toBe(received.threadId);

    const { runtime } = makeRuntime(accountId);
    await runtime.markMailboxRead(inbox);

    expect(repo.getMessageRow(received.id)?.is_unread).toBe(0);
    expect(repo.getMessageRow(junk.id)?.is_unread).toBe(1);
    expect(repo.getThreadRow(received.threadId)?.has_unread).toBe(1);

    await runtime.markMailboxRead(spam);

    expect(repo.getMessageRow(junk.id)?.is_unread).toBe(0);
    expect(repo.getThreadRow(received.threadId)?.has_unread).toBe(0);
  });

  test("stores the UIDs in batches of at most 100", async () => {
    const accountId = crypto.randomUUID();
    seedAccount(accountId, "batches@163.com");
    const uids: number[] = [];
    for (let index = 0; index < 120; index += 1) {
      uids.push(
        ingest({
          accountId,
          path: inbox,
          role: "inbox",
          subject: `批量 ${index}`,
          seen: false,
        }).uid,
      );
    }

    const { runtime, calls } = makeRuntime(accountId);
    const updated = await runtime.markMailboxRead(inbox);

    expect(updated).toBe(120);
    expect(calls.map((call) => call.uids.length)).toEqual([100, 20]);
    expect(calls.flatMap((call) => call.uids)).toEqual(uids);
  });

  test("refuses to store flags when the server's UIDVALIDITY changed", async () => {
    const accountId = crypto.randomUUID();
    seedAccount(accountId, "stale@163.com");
    const message = ingest({
      accountId,
      path: inbox,
      role: "inbox",
      subject: "过期的 UID",
      seen: false,
    });

    const { runtime, calls } = makeRuntime(accountId, UID_VALIDITY + 1);

    await expect(runtime.markMailboxRead(inbox)).rejects.toThrow("mailbox.recreated");
    expect(calls).toHaveLength(0);
    expect(repo.getMessageRow(message.id)?.is_unread).toBe(1);
  });

  test("keeps the folder unread when the server refuses the store", async () => {
    const accountId = crypto.randomUUID();
    seedAccount(accountId, "refused@163.com");
    const message = ingest({
      accountId,
      path: inbox,
      role: "inbox",
      subject: "被拒绝的标记",
      seen: false,
    });

    const { runtime, calls, events } = makeRuntime(accountId, UID_VALIDITY, true);

    await expect(runtime.markMailboxRead(inbox)).rejects.toThrow("imap.flag_store_refused");
    expect(calls).toHaveLength(1);
    expect(repo.getMessageRow(message.id)?.is_unread).toBe(1);
    expect(events.filter((event) => event.type === "mail")).toHaveLength(0);
  });
});

describe("markAllRead", () => {
  const onlineId = crypto.randomUUID();
  const demoId = "demo-account";
  const managerCalls: Array<{ accountId: string; path: string }> = [];
  const localChanges: string[] = [];
  let managerError: string | null = null;

  const manager = {
    async markMailboxRead(accountId: string, path: string) {
      managerCalls.push({ accountId, path });
      if (managerError) throw new Error(managerError);
      return 1;
    },
  };

  function readAll(input: { accountId?: string; path?: string } = {}) {
    return markAllRead(manager, input, (accountId) => localChanges.push(accountId));
  }

  beforeAll(() => {
    // The runtime tests above leave their own accounts behind; the unified
    // inbox reaches every account in the database, so start from an empty one.
    getDb().exec("DELETE FROM account");
    seedAccount(onlineId, "online@163.com");
    seedAccount(demoId, "demo@163.com", { disabled: true });
  });

  test("the unified inbox reaches every account's inbox and nothing else", async () => {
    const demoInbox = ingest({
      accountId: demoId,
      path: inbox,
      role: "inbox",
      subject: "演示收件箱",
      seen: false,
    });
    const demoSpam = ingest({
      accountId: demoId,
      path: spam,
      role: "spam",
      subject: "演示垃圾邮件",
      seen: false,
    });

    const result = await readAll();

    expect(result.failures).toEqual([]);
    // The connected account goes through IMAP, the disabled one locally.
    expect(managerCalls).toEqual([{ accountId: onlineId, path: inbox }]);
    expect(localChanges).toEqual([demoId]);
    expect(result.updated).toBe(2);
    expect(repo.getMessageRow(demoInbox.id)?.is_unread).toBe(0);
    expect(repo.getMessageRow(demoSpam.id)?.is_unread).toBe(1);
  });

  test("one account without a path means that account's inbox", async () => {
    managerCalls.length = 0;

    const result = await readAll({ accountId: onlineId });

    expect(result.failures).toEqual([]);
    expect(managerCalls).toEqual([{ accountId: onlineId, path: inbox }]);
  });

  test("the spam folder is allowed", async () => {
    managerCalls.length = 0;

    await readAll({ accountId: onlineId, path: spam });

    expect(managerCalls).toEqual([{ accountId: onlineId, path: spam }]);
  });

  test("drafts and trash are refused", async () => {
    managerCalls.length = 0;

    for (const path of [drafts, trash]) {
      const error = await readAll({ accountId: onlineId, path }).catch(
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(MarkAllReadError);
      expect((error as MarkAllReadError).status).toBe(400);
      expect((error as MarkAllReadError).code).toBe("mailbox.read_all_unsupported");
    }
    expect(managerCalls).toEqual([]);
  });

  test("a path without an account is refused", async () => {
    await expect(readAll({ path: inbox })).rejects.toThrow("mailbox.account_required");
  });

  test("an unknown account is refused", async () => {
    await expect(readAll({ accountId: crypto.randomUUID() })).rejects.toThrow("accounts.not_found");
  });

  test("one unreachable account does not stop the others", async () => {
    managerCalls.length = 0;
    managerError = "账号未启动，请重新连接";
    const demoInbox = ingest({
      accountId: demoId,
      path: inbox,
      role: "inbox",
      subject: "演示收件箱 2",
      seen: false,
    });

    const result = await readAll();

    managerError = null;
    expect(result.failures).toEqual([
      {
        accountId: onlineId,
        path: inbox,
        error: {
          code: "mailbox.mark_read_failed",
          params: { detail: "账号未启动，请重新连接" },
        },
      },
    ]);
    expect(result.updated).toBe(1);
    expect(repo.getMessageRow(demoInbox.id)?.is_unread).toBe(0);
  });
});
