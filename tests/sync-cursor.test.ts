import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { syncMailbox } from "../src/imap/sync.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-sync-cursor-"));
const accountId = crypto.randomUUID();

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "cursor@example.com",
    display_name: "Cursor",
    provider: "163",
    color: "#d93a3a",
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
      to: [{ address: "cursor@example.com" }],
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

describe("stored sync cursor", () => {
  test("keeps the cursor when the server omits UIDNEXT", async () => {
    const ranges: string[] = [];
    const first = folderClient("INBOX", 21, [5, 6], undefined, ranges);
    const firstResult = await syncMailbox({ accountId, client: first, role: "inbox" }, "INBOX");
    expect(firstResult.uidNext).toBe(7);
    ranges.length = 0;

    // The early-return path used to store the server's missing UIDNEXT (0),
    // which made the next sync fetch the whole folder again.
    const second = folderClient("INBOX", 21, [5, 6], undefined, ranges);
    const result = await syncMailbox({ accountId, client: second, role: "inbox" }, "INBOX");

    expect(ranges).toEqual([]);
    expect(result.added).toBe(0);
    expect(result.uidNext).toBe(7);
    expect(repo.getMailboxState(accountId, "INBOX")?.uid_next).toBe(7);
  });

  test("a count change at the cursor re-fetches without reporting new mail", async () => {
    const ranges: string[] = [];
    const first = folderClient("Archive", 22, [5, 6], 7, ranges);
    await syncMailbox({ accountId, client: first, role: "archive" }, "Archive");
    ranges.length = 0;

    // The folder lost a message. The fetch starts at UIDNEXT, where an RFC
    // 3501 server hands back its highest UID (6) one more time.
    const second = {
      mailbox: { path: "Archive", exists: 1, uidValidity: 22, uidNext: 7 },
      getMailboxLock: async () => ({ release() {} }),
      fetch: async function* (range: string) {
        ranges.push(range);
        yield message(6);
      },
    } as unknown as Parameters<typeof syncMailbox>[0]["client"];
    const result = await syncMailbox({ accountId, client: second, role: "archive" }, "Archive");

    expect(ranges).toEqual(["7:*"]);
    expect(result.added).toBe(0);
    expect(result.uidNext).toBe(7);
    expect(repo.getMailboxState(accountId, "Archive")?.exists_count).toBe(1);
  });

  test("the cursor never falls behind a UID the server handed out", async () => {
    const ranges: string[] = [];
    const first = folderClient("Notes", 24, [5, 6], 7, ranges);
    await syncMailbox({ accountId, client: first, role: "custom" }, "Notes");
    ranges.length = 0;

    // UIDNEXT lags behind the highest UID (9) and the count changed, so the
    // folder is fetched once more; the cursor has to end past 9.
    const second = folderClient("Notes", 24, [5, 6, 9], 7, ranges);
    const result = await syncMailbox({ accountId, client: second, role: "custom" }, "Notes");

    expect(ranges).toEqual(["7:*"]);
    expect(result.added).toBe(1);
    expect(result.uidNext).toBe(10);
    expect(repo.getMailboxState(accountId, "Notes")?.uid_next).toBe(10);
  });

  test("a message fetched again is not new mail", async () => {
    const ranges: string[] = [];
    const first = folderClient("Sent", 23, [5, 6], undefined, ranges);
    await syncMailbox({ accountId, client: first, role: "sent" }, "Sent");
    ranges.length = 0;

    // A cursor some older build left at 0 forces a full re-fetch.
    repo.upsertMailboxState({
      accountId,
      path: "Sent",
      uidValidity: 23,
      uidNext: 0,
      highestModSeq: 0,
      existsCount: 2,
      lastSyncedAt: new Date().toISOString(),
    });
    const second = folderClient("Sent", 23, [5, 6, 7], undefined, ranges);
    const result = await syncMailbox({ accountId, client: second, role: "sent" }, "Sent");

    expect(ranges).toEqual(["1:*"]);
    expect(result.scanned).toBe(3);
    expect(result.added).toBe(1);
    expect(repo.getMessageByUid(accountId, "Sent", 23, 7)).not.toBeNull();
    expect(repo.getMailboxState(accountId, "Sent")?.uid_next).toBe(8);
  });
});
