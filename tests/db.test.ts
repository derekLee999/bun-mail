import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { ingestMessage, syncMailbox } from "../src/imap/sync.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-test-"));
const accountId = crypto.randomUUID();

function seedAccount(id: string, email: string) {
  repo.insertAccount({
    id,
    email,
    display_name: "Test",
    provider: "gmail",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
}

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  seedAccount(accountId, "me@example.com");
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("threading", () => {
  test("groups a reply under its parent", () => {
    const first = ingestMessage({
      accountId,
      mailboxPath: "INBOX",
      role: "inbox",
      uidValidity: 10,
      msg: {
        uid: 1,
        size: 100,
        flags: new Set(),
        internalDate: new Date("2026-01-01T00:00:00Z"),
        envelope: {
          subject: "项目进度",
          messageId: "<m1@example.com>",
          from: [{ name: "张三", address: "a@example.com" }],
          to: [{ address: "me@example.com" }],
        },
      },
    });

    const second = ingestMessage({
      accountId,
      mailboxPath: "INBOX",
      role: "inbox",
      uidValidity: 10,
      msg: {
        uid: 2,
        size: 120,
        flags: new Set(),
        internalDate: new Date("2026-01-02T00:00:00Z"),
        envelope: {
          subject: "Re: 项目进度",
          messageId: "<m2@example.com>",
          inReplyTo: "<m1@example.com>",
          from: [{ name: "李四", address: "b@example.com" }],
          to: [{ address: "me@example.com" }],
        },
      },
    });

    const firstRow = repo.getMessageRow(first);
    const secondRow = repo.getMessageRow(second);
    expect(firstRow?.thread_id).toBe(secondRow?.thread_id);

    const thread = repo.getThreadRow(firstRow!.thread_id);
    expect(thread?.message_count).toBe(2);
    expect(thread?.in_inbox).toBe(1);
  });

  test("keeps unrelated messages apart", () => {
    const id = ingestMessage({
      accountId,
      mailboxPath: "INBOX",
      role: "inbox",
      uidValidity: 10,
      msg: {
        uid: 3,
        size: 90,
        flags: new Set(),
        internalDate: new Date("2026-01-03T00:00:00Z"),
        envelope: {
          subject: "另一件事",
          messageId: "<other@example.com>",
          from: [{ address: "c@example.com" }],
          to: [{ address: "me@example.com" }],
        },
      },
    });
    const row = repo.getMessageRow(id);
    expect(row?.thread_id).not.toBe(1);
  });
});

describe("listing and search", () => {
  test("lists unified inbox threads newest first", () => {
    const { rows, total } = repo.listThreadRows({
      view: "unified",
      limit: 20,
      offset: 0,
    });
    expect(total).toBeGreaterThanOrEqual(2);
    expect(rows[0].last_date >= rows[rows.length - 1].last_date).toBe(true);
  });

  test("indexes bodies for trigram search", () => {
    const messages = repo.listMessagesByThread(1);
    expect(messages.length).toBe(2);
    repo.saveMessageBody(messages[0].id, {
      html: "<p>项目需要本周五之前完成</p>",
      text: "项目需要本周五之前完成",
      headers: "",
    });
    repo.indexMessage(messages[0].id);

    const hit = repo.listThreadRows({ view: "search", q: "本周五", limit: 10, offset: 0 });
    expect(hit.total).toBe(1);

    const miss = repo.listThreadRows({ view: "search", q: "不存在的词", limit: 10, offset: 0 });
    expect(miss.total).toBe(0);
  });

  test("filters by mailbox", () => {
    const inbox = repo.listThreadRows({
      view: "mailbox",
      accountId,
      mailboxPath: "INBOX",
      limit: 20,
      offset: 0,
    });
    expect(inbox.total).toBeGreaterThan(0);

    const sent = repo.listThreadRows({
      view: "mailbox",
      accountId,
      mailboxPath: "Sent",
      limit: 20,
      offset: 0,
    });
    expect(sent.total).toBe(0);
  });

  test("filters to threads that still have unread mail", () => {
    const all = repo.listThreadRows({ view: "unified", limit: 50, offset: 0 });
    const unread = repo.listThreadRows({
      view: "unified",
      unreadOnly: true,
      limit: 50,
      offset: 0,
    });

    expect(unread.total).toBeLessThanOrEqual(all.total);
    expect(unread.total).toBeGreaterThan(0);
    for (const row of unread.rows) expect(row.has_unread).toBe(1);
  });

  test("counts unread INBOX messages for the Dock badge", () => {
    const before = repo.unifiedInboxUnreadCount();
    const unread = repo.listMessagesByThread(1).find((message) => message.is_unread)!;
    repo.updateMessageFlags(unread.id, { isUnread: false });
    expect(repo.unifiedInboxUnreadCount()).toBe(before - 1);
  });

  test("a read thread drops out of the unread filter", () => {
    // Everything seeded above is unread, so read one thread first. The
    // "flags and deletion" block below still needs thread 1 to hold unread
    // mail, so the unrelated thread is the one that gets read.
    const seeded = repo.listThreadRows({ view: "unified", limit: 50, offset: 0 });
    const target = seeded.rows.find((row) => row.id !== 1)!;
    for (const message of repo.listMessagesByThread(target.id)) {
      repo.updateMessageFlags(message.id, { isUnread: false });
    }
    repo.recomputeThread(target.id);

    const all = repo.listThreadRows({ view: "unified", limit: 50, offset: 0 });
    const unread = repo.listThreadRows({
      view: "unified",
      unreadOnly: true,
      limit: 50,
      offset: 0,
    });

    expect(unread.total).toBe(all.total - 1);
    for (const row of unread.rows) expect(row.has_unread).toBe(1);
  });
});

describe("flags and deletion", () => {
  test("updates flags and thread aggregates", () => {
    const message = repo.listMessagesByThread(1)[0];
    repo.updateMessageFlags(message.id, { isUnread: false, isStarred: true });
    repo.recomputeThread(message.thread_id);

    const thread = repo.getThreadRow(message.thread_id);
    expect(thread?.has_starred).toBe(1);
    expect(thread?.has_unread).toBe(1); // the second message is unread
  });

  test("deleting every message removes the thread", () => {
    const messages = repo.listMessagesByThread(1);
    const threadId = messages[0].thread_id;
    for (const message of messages) {
      repo.deleteMessageRow(message.id);
      repo.deleteFromIndex(message.id);
    }
    repo.recomputeThread(threadId);

    for (const message of messages) expect(repo.getMessageRow(message.id)).toBeNull();
    expect(repo.getThreadRow(threadId)).toBeNull();
  });
});

describe("drafts", () => {
  test("saves and lists a draft", () => {
    repo.saveDraft({
      id: "draft-1",
      accountId,
      to: ["a@example.com"],
      cc: [],
      bcc: ["secret@example.com"],
      subject: "草稿",
      text: "hello",
      html: "<p>hello</p>",
      attachments: [],
      inReplyTo: null,
      references: [],
    });
    const drafts = repo.listDrafts();
    expect(drafts.length).toBe(1);
    expect(drafts[0].subject).toBe("草稿");
    expect(drafts[0].bcc_json).toBe('["secret@example.com"]');
    expect(repo.getDraft("draft-1")?.html).toBe("<p>hello</p>");
    repo.deleteDraft("draft-1");
    expect(repo.getDraft("draft-1")).toBeNull();
  });
});
describe("message preferences", () => {
  test("persists the show-images flag per message", () => {
    const id = ingestMessage({
      accountId,
      mailboxPath: "INBOX",
      role: "inbox",
      uidValidity: 11,
      msg: {
        uid: 9001,
        size: 100,
        flags: new Set(),
        internalDate: new Date("2026-03-01T00:00:00Z"),
        envelope: {
          subject: "带远程图片的邮件",
          messageId: "<images@example.com>",
          from: [{ name: "Sender", address: "sender@example.com" }],
          to: [{ address: "me@example.com" }],
        },
      },
    });

    expect(repo.getMessageRow(id)?.show_images).toBe(0);
    repo.setMessageShowImages(id, true);
    expect(repo.getMessageRow(id)?.show_images).toBe(1);
    repo.setMessageShowImages(id, false);
    expect(repo.getMessageRow(id)?.show_images).toBe(0);
  });
});

describe("mailbox state sync", () => {
  test("handles folders whose SELECT response omits UIDNEXT", async () => {
    const path = "163/草稿箱";
    const client = {
      mailbox: { path, exists: 0, uidValidity: 42 },
      getMailboxLock: async () => ({ release() {} }),
      fetch: async function* () {},
    } as unknown as Parameters<typeof syncMailbox>[0]["client"];

    const result = await syncMailbox({ accountId, client, role: "drafts" }, path);
    expect(result.added).toBe(0);
    expect(result.uidNext).toBe(1);
    expect(repo.getMailboxState(accountId, path)?.uid_next).toBe(1);
  });

  test("derives UIDNEXT when the server omits it for a non-empty folder", async () => {
    const path = "163/已发送";
    const messages = [
      {
        uid: 12,
        size: 100,
        flags: new Set<string>(),
        internalDate: new Date("2026-12-02T08:00:00Z"),
        envelope: {
          subject: "已发送测试",
          messageId: "<sent-12@example.com>",
          from: [{ address: "me@example.com" }],
          to: [{ address: "you@example.com" }],
        },
      },
    ];
    const client = {
      mailbox: { path, exists: 1, uidValidity: 43 },
      getMailboxLock: async () => ({ release() {} }),
      fetch: async function* () {
        for (const message of messages) yield message;
      },
    } as unknown as Parameters<typeof syncMailbox>[0]["client"];

    const result = await syncMailbox({ accountId, client, role: "sent" }, path);
    expect(result.added).toBe(1);
    expect(result.uidNext).toBe(13);
    expect(repo.getMailboxState(accountId, path)?.uid_next).toBe(13);
  });
});

describe("account name", () => {
  test("updates the display name", () => {
    const id = crypto.randomUUID();
    repo.insertAccount({
      id,
      email: "rename@example.com",
      display_name: "旧名称",
      provider: "gmail",
      color: "#2f5fd0",
      sort_order: 9,
      created_at: new Date().toISOString(),
    });

    repo.updateAccountDisplayName(id, "工作邮箱");
    expect(repo.getAccountRow(id)?.display_name).toBe("工作邮箱");
  });

  test("stores a sender name", () => {
    const id = crypto.randomUUID();
    repo.insertAccount({
      id,
      email: "sender@example.com",
      display_name: "工作邮箱",
      sender_name: "张三",
      provider: "gmail",
      color: "#2f5fd0",
      sort_order: 10,
      created_at: new Date().toISOString(),
    });

    expect(repo.getAccountRow(id)?.sender_name).toBe("张三");
  });

  test("updates the display and sender names together", () => {
    const id = crypto.randomUUID();
    repo.insertAccount({
      id,
      email: "names@example.com",
      display_name: "旧名称",
      sender_name: "",
      provider: "qq",
      color: "#12b7f5",
      sort_order: 11,
      created_at: new Date().toISOString(),
    });

    repo.updateAccountNames(id, "公司邮箱", "李四");
    const row = repo.getAccountRow(id);
    expect(row?.display_name).toBe("公司邮箱");
    expect(row?.sender_name).toBe("李四");

    // An empty sender name means "follow the display name".
    repo.updateAccountSenderName(id, "");
    expect(repo.getAccountRow(id)?.sender_name).toBe("");
  });
});

describe("account avatar", () => {
  test("stores and reads back an uploaded avatar data url", () => {
    const id = crypto.randomUUID();
    const avatar = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
    repo.insertAccount({
      id,
      email: "avatar@example.com",
      display_name: "Avatar",
      provider: "163",
      color: "#d93a3a",
      avatar,
      sort_order: 1,
      created_at: new Date().toISOString(),
    });

    expect(repo.getAccountRow(id)?.avatar).toBe(avatar);
  });

  test("replaces and clears an avatar after the account exists", () => {
    const id = crypto.randomUUID();
    repo.insertAccount({
      id,
      email: "avatar-update@example.com",
      display_name: "Avatar",
      provider: "qq",
      color: "#12b7f5",
      sort_order: 2,
      created_at: new Date().toISOString(),
    });

    const first = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";
    repo.updateAccountAvatar(id, first);
    expect(repo.getAccountRow(id)?.avatar).toBe(first);

    const second = "data:image/png;base64,iVBORw0KGgo=";
    repo.updateAccountAvatar(id, second);
    expect(repo.getAccountRow(id)?.avatar).toBe(second);

    repo.updateAccountAvatar(id, "");
    expect(repo.getAccountRow(id)?.avatar).toBe("");
  });
});
