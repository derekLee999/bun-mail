import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { ingestMessage, syncMailbox } from "../src/imap/sync.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-draft-reconcile-"));
const accountId = crypto.randomUUID();
const draftsPath = "草稿箱";
const inboxPath = "INBOX";

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "reconcile@example.com",
    display_name: "对账",
    provider: "163",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
  repo.replaceMailboxes(accountId, [
    { path: inboxPath, name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
    { path: draftsPath, name: "草稿箱", role: "drafts", delimiter: "/", subscribed: true },
  ]);
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

function draft(uid: number, subject: string) {
  return {
    uid,
    size: 100,
    flags: new Set(["\\Seen", "\\Draft"]),
    internalDate: new Date("2026-12-02T10:00:00Z"),
    envelope: {
      subject,
      messageId: `<draft-${uid}@example.com>`,
      from: [{ name: "我", address: "reconcile@example.com" }],
      to: [{ address: "you@example.com" }],
    },
  };
}

function ingestDraft(uid: number) {
  return ingestMessage({
    accountId,
    mailboxPath: draftsPath,
    role: "drafts",
    uidValidity: 42,
    msg: draft(uid, `draft ${uid}`),
  });
}

describe("draft mailbox reconciliation", () => {
  test("removes local drafts that no longer exist on the server", async () => {
    const staleId = ingestDraft(10);
    const currentId = ingestDraft(12);
    const staleRow = repo.getMessageRow(staleId)!;

    const client = {
      mailbox: { path: draftsPath, exists: 1, uidValidity: 42, uidNext: 13 },
      getMailboxLock: async () => ({ release() {} }),
      fetch: async function* () {
        yield draft(12, "draft 12");
      },
      search: async () => [12],
    } as unknown as Parameters<typeof syncMailbox>[0]["client"];

    const result = await syncMailbox(
      { accountId, client, role: "drafts" },
      draftsPath,
    );

    expect(result.scanned).toBe(1);
    expect(repo.getMessageRow(staleId)).toBeNull();
    expect(repo.getMessageRow(currentId)).not.toBeNull();
    expect(repo.getThreadRow(staleRow.thread_id)).toBeNull();
  });

  test("removes every local draft when the server folder is empty", async () => {
    const staleId = ingestDraft(20);

    const client = {
      mailbox: { path: draftsPath, exists: 0, uidValidity: 42, uidNext: 21 },
      getMailboxLock: async () => ({ release() {} }),
      fetch: async function* () {},
      search: async () => [],
    } as unknown as Parameters<typeof syncMailbox>[0]["client"];

    await syncMailbox({ accountId, client, role: "drafts" }, draftsPath);
    expect(repo.getMessageRow(staleId)).toBeNull();
  });
});