import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { ingestMessage } from "../src/imap/sync.ts";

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
      to: "a@example.com",
      cc: "",
      subject: "草稿",
      body: "hello",
    });
    const drafts = repo.listDrafts();
    expect(drafts.length).toBe(1);
    expect(drafts[0].subject).toBe("草稿");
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
