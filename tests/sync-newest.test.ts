import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { syncMailbox } from "../src/imap/sync.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-sync-newest-"));
const accountId = crypto.randomUUID();

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "newest@example.com",
    display_name: "Newest",
    provider: "gmail",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

function message(uid: number) {
  return {
    uid,
    size: 100,
    flags: new Set<string>(),
    internalDate: new Date("2026-12-05T08:00:00Z"),
    envelope: {
      subject: `mail ${uid}`,
      messageId: `<m${uid}@example.com>`,
      from: [{ address: "sender@example.com" }],
      to: [{ address: "newest@example.com" }],
    },
  };
}

/** Folder client that honours the fetched range and records every range. */
function folderClient(
  path: string,
  uidValidity: number,
  uids: number[],
  uidNext: number | undefined,
  ranges: string[],
) {
  return {
    mailbox: {
      path,
      exists: uids.length,
      uidValidity,
      ...(uidNext === undefined ? {} : { uidNext }),
    },
    getMailboxLock: async () => ({ release() {} }),
    fetch: async function* (range: string) {
      ranges.push(range);
      const start = Number(String(range).split(":")[0]);
      for (const uid of uids) if (uid >= start) yield message(uid);
    },
  } as unknown as Parameters<typeof syncMailbox>[0]["client"];
}

describe("first sync window", () => {
  test("takes the newest messages when the folder is larger than the limit", async () => {
    const ranges: string[] = [];
    const client = folderClient("INBOX", 11, [1, 2, 3, 4, 5], 6, ranges);

    const result = await syncMailbox({ accountId, client, role: "inbox" }, "INBOX", {
      limit: 2,
    });

    expect(ranges).toEqual(["4:*"]);
    expect(result.added).toBe(2);
    expect(result.limitHit).toBe(true);
    expect(result.uidNext).toBe(6);
    expect(repo.getMessageByUid(accountId, "INBOX", 11, 5)).not.toBeNull();
    expect(repo.getMessageByUid(accountId, "INBOX", 11, 4)).not.toBeNull();
    expect(repo.getMessageByUid(accountId, "INBOX", 11, 3)).toBeNull();
    expect(repo.getMessageByUid(accountId, "INBOX", 11, 1)).toBeNull();
    expect(repo.getMailboxState(accountId, "INBOX")?.uid_next).toBe(6);
  });

  test("reads the whole folder when it fits in the limit", async () => {
    const ranges: string[] = [];
    const client = folderClient("Archive", 12, [1, 2, 3], 4, ranges);

    const result = await syncMailbox({ accountId, client, role: "archive" }, "Archive", {
      limit: 10,
    });

    expect(ranges).toEqual(["1:*"]);
    expect(result.added).toBe(3);
    expect(repo.getMessageByUid(accountId, "Archive", 12, 1)).not.toBeNull();
  });

  test("resumes from the stored cursor on the next sync", async () => {
    const ranges: string[] = [];
    // Two more messages arrived in the INBOX synced above (UIDNEXT was 6).
    const client = folderClient("INBOX", 11, [1, 2, 3, 4, 5, 6, 7], 8, ranges);

    const result = await syncMailbox({ accountId, client, role: "inbox" }, "INBOX", {
      limit: 2,
    });

    expect(ranges).toEqual(["6:*"]);
    expect(result.added).toBe(2);
    expect(repo.getMessageByUid(accountId, "INBOX", 11, 7)).not.toBeNull();
    expect(repo.getMailboxState(accountId, "INBOX")?.uid_next).toBe(8);
  });

  test("keeps the full range when the server omits UIDNEXT", async () => {
    const ranges: string[] = [];
    const client = folderClient("Sent", 13, [1, 2, 3, 4, 5], undefined, ranges);

    const result = await syncMailbox({ accountId, client, role: "sent" }, "Sent", {
      limit: 2,
    });

    // Without UIDNEXT there is nothing to anchor a newest-first window to.
    expect(ranges).toEqual(["1:*"]);
    expect(result.added).toBe(2);
    expect(result.uidNext).toBe(3);
  });
});
