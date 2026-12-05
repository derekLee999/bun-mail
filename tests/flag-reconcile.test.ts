import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, getDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { reconcileMailboxFlags } from "../src/imap/reconcile.ts";
import { ingestMessage } from "../src/imap/sync.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-reconcile-"));
const accountId = crypto.randomUUID();

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "reconcile@example.com",
    display_name: "Reconcile",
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

interface ServerMessage {
  uid: number;
  flags: string[];
  modseq?: number;
}

interface FetchCall {
  range: unknown;
  changedSince?: number;
}

/** One folder per test, so the rows of an earlier test stay untouched. */
interface Folder {
  path: string;
  uidValidity: number;
}

function folder(name: string, uidValidity: number): Folder {
  return { path: `INBOX-${name}`, uidValidity };
}

/**
 * A folder whose flags the test controls. `condstore` makes it honour
 * CHANGEDSINCE the way a real server does; otherwise every message in the
 * requested range comes back.
 */
function flagClient(
  target: Folder,
  options: {
    exists: number;
    messages: ServerMessage[];
    condstore?: boolean;
    highestModseq?: number;
    calls: FetchCall[];
  },
) {
  const client = {
    mailbox: {
      path: target.path,
      uidValidity: target.uidValidity,
      exists: options.exists,
      highestModseq:
        options.highestModseq === undefined ? undefined : BigInt(options.highestModseq),
    },
    capabilities: new Set(options.condstore ? ["CONDSTORE"] : []),
    async getMailboxLock(path: string) {
      return { path, release() {} };
    },
    async search() {
      return options.messages.map((message) => message.uid);
    },
    fetch: async function* (
      range: string | number[],
      _query: unknown,
      fetchOptions?: { changedSince?: number },
    ) {
      options.calls.push({ range, changedSince: fetchOptions?.changedSince });
      const wanted = Array.isArray(range) ? new Set(range) : null;
      for (const message of options.messages) {
        if (wanted && !wanted.has(message.uid)) continue;
        if (
          fetchOptions?.changedSince !== undefined &&
          (message.modseq ?? 0) <= fetchOptions.changedSince
        ) {
          continue;
        }
        yield { uid: message.uid, flags: new Set(message.flags) };
      }
    },
  };
  return client as unknown as Parameters<typeof reconcileMailboxFlags>[0]["client"];
}

function store(target: Folder, uid: number, flags: string[]): number {
  return ingestMessage({
    accountId,
    mailboxPath: target.path,
    role: "inbox",
    uidValidity: target.uidValidity,
    msg: {
      uid,
      size: 100,
      flags: new Set(flags),
      internalDate: new Date("2026-12-05T08:00:00Z"),
      envelope: {
        subject: `mail ${uid}`,
        messageId: `<m${uid}@${target.path}.example.com>`,
        from: [{ address: "sender@example.com" }],
        to: [{ address: "reconcile@example.com" }],
      },
    },
  });
}

/** `windowStart`: 1 = the whole folder was synced, 0 = not recorded. */
function setState(
  target: Folder,
  highestModSeq: number,
  existsCount: number,
  windowStart = 1,
): void {
  repo.upsertMailboxState({
    accountId,
    path: target.path,
    uidValidity: target.uidValidity,
    uidNext: 100,
    windowStart,
    highestModSeq,
    existsCount,
    lastSyncedAt: new Date().toISOString(),
  });
}

/**
 * A folder whose index holds UIDs 50 and 52 while the server also has 51
 * (never stored) and 40 (older than anything stored).
 */
function folderWithGap(name: string, uidValidity: number, windowStart: number) {
  const target = folder(name, uidValidity);
  store(target, 50, []);
  store(target, 52, ["\Seen"]);
  setState(target, 0, 2, windowStart);
  const calls: FetchCall[] = [];
  const client = {
    mailbox: { path: target.path, uidValidity: target.uidValidity, exists: 4 },
    capabilities: new Set<string>(),
    async getMailboxLock(path: string) {
      return { path, release() {} };
    },
    async search() {
      return [40, 50, 51, 52];
    },
    fetch: async function* (range: string | number[], query: { envelope?: boolean }) {
      calls.push({ range });
      if (!Array.isArray(range)) return;
      if (query.envelope) {
        for (const uid of range) {
          if (uid === 50 || uid === 52) continue;
          yield {
            uid,
            size: 100,
            flags: new Set<string>(),
            internalDate: new Date("2026-12-05T09:00:00Z"),
            envelope: {
              subject: `漏掉的邮件 ${uid}`,
              messageId: `<missed-${uid}@example.com>`,
              from: [{ address: "sender@example.com" }],
              to: [{ address: "reconcile@example.com" }],
            },
          };
        }
        return;
      }
      for (const uid of range) {
        yield { uid, flags: new Set(uid === 52 ? ["\Seen"] : []) };
      }
    },
  } as unknown as Parameters<typeof reconcileMailboxFlags>[0]["client"];
  return { target, client };
}

describe("flag reconciliation", () => {
  test("corrects flags that changed on another device", async () => {
    const target = folder("flags", 41);
    const first = store(target, 1, []);
    const second = store(target, 2, []);
    const third = store(target, 3, []);
    setState(target, 0, 3);

    const calls: FetchCall[] = [];
    const client = flagClient(target, {
      exists: 3,
      calls,
      messages: [
        { uid: 1, flags: ["\\Seen"] },
        { uid: 2, flags: ["\\Seen", "\\Flagged"] },
        { uid: 3, flags: ["\\Seen", "\\Answered"] },
      ],
    });
    const result = await reconcileMailboxFlags({ accountId, client, role: "inbox" }, target.path);

    expect(result.expungesChecked).toBe(true);
    expect(result.changed).toBe(3);
    expect(result.removed).toBe(0);
    expect(result.threadIds).toHaveLength(3);
    expect(repo.getMessageRow(first)!.is_unread).toBe(0);
    expect(repo.getMessageRow(second)!.is_starred).toBe(1);
    expect(repo.getMessageRow(third)!.is_answered).toBe(1);
    // Without CONDSTORE only the stored UIDs are asked for, in one batch.
    expect(calls[0].range).toEqual([1, 2, 3]);
    expect(calls[0].changedSince).toBeUndefined();
    for (const id of [first, second, third]) {
      expect(repo.getThreadRow(repo.getMessageRow(id)!.thread_id)!.has_unread).toBe(0);
    }
  });

  test("drops messages the server no longer has", async () => {
    const target = folder("expunge", 42);
    const kept = store(target, 10, []);
    const gone = store(target, 11, []);
    setState(target, 0, 2);

    const client = flagClient(target, {
      exists: 1,
      calls: [],
      messages: [{ uid: 10, flags: [] }],
    });
    const result = await reconcileMailboxFlags({ accountId, client, role: "inbox" }, target.path);

    expect(result.removed).toBe(1);
    expect(repo.getMessageRow(kept)).not.toBeNull();
    expect(repo.getMessageRow(gone)).toBeNull();
  });

  test("keeps the folder when the server momentarily reports nothing", async () => {
    const target = folder("empty", 43);
    const kept = store(target, 20, []);
    setState(target, 0, 1);

    const client = flagClient(target, { exists: 1, calls: [], messages: [] });
    const result = await reconcileMailboxFlags({ accountId, client, role: "inbox" }, target.path);

    expect(result.removed).toBe(0);
    expect(repo.getMessageRow(kept)).not.toBeNull();
  });

  test("asks a CONDSTORE server only for what changed since last time", async () => {
    const target = folder("condstore", 44);
    const first = store(target, 30, []);
    const second = store(target, 31, []);
    setState(target, 10, 2);

    const calls: FetchCall[] = [];
    const client = flagClient(target, {
      exists: 2,
      condstore: true,
      highestModseq: 25,
      calls,
      messages: [
        { uid: 30, flags: [], modseq: 5 },
        { uid: 31, flags: ["\\Seen"], modseq: 20 },
      ],
    });
    const result = await reconcileMailboxFlags({ accountId, client, role: "inbox" }, target.path);

    expect(calls).toHaveLength(1);
    expect(calls[0].changedSince).toBe(10);
    // The UID list is still checked, so expunged mail is found here too.
    expect(result.expungesChecked).toBe(true);
    expect(result.changed).toBe(1);
    expect(repo.getMessageRow(first)!.is_unread).toBe(1);
    expect(repo.getMessageRow(second)!.is_unread).toBe(0);
    // The new HIGHESTMODSEQ is remembered so the next run stays a delta.
    expect(repo.getMailboxState(accountId, target.path)!.highest_mod_seq).toBe(25);
  });

  test("leaves a folder alone after the server rebuilt it", async () => {
    const target = folder("rebuilt", 45);
    setState(target, 0, 1);
    const client = flagClient({ path: target.path, uidValidity: 99 }, {
      exists: 1,
      calls: [],
      messages: [],
    });
    const result = await reconcileMailboxFlags({ accountId, client, role: "inbox" }, target.path);
    expect(result.skipped).toBe("uid-validity");
    expect(result.changed).toBe(0);
  });

  test("stores every message a fully synced folder is missing", async () => {
    const { target, client } = folderWithGap("missing-all", 46, 1);
    const result = await reconcileMailboxFlags(
      { accountId, client, role: "inbox" },
      target.path,
      { flags: false },
    );

    // Nothing below the stored range is "expected" here: the folder fits.
    expect(result.added).toBe(2);
    expect(result.removed).toBe(0);
    expect(
      repo.getMessageByUid(accountId, target.path, target.uidValidity, 51)?.subject,
    ).toBe("漏掉的邮件 51");
    expect(
      repo.getMessageByUid(accountId, target.path, target.uidValidity, 40)?.subject,
    ).toBe("漏掉的邮件 40");
  });

  test("leaves the part of a folder that was never synced alone", async () => {
    const { target, client } = folderWithGap("missing-window", 47, 50);
    const result = await reconcileMailboxFlags(
      { accountId, client, role: "inbox" },
      target.path,
      { flags: false },
    );

    expect(result.added).toBe(1);
    expect(
      repo.getMessageByUid(accountId, target.path, target.uidValidity, 51)?.subject,
    ).toBe("漏掉的邮件 51");
    expect(repo.getMessageByUid(accountId, target.path, target.uidValidity, 40)).toBeNull();
  });

  test("treats the oldest stored message as the bound when the window is not recorded", async () => {
    const { target, client } = folderWithGap("missing-legacy", 48, 0);
    const result = await reconcileMailboxFlags(
      { accountId, client, role: "inbox" },
      target.path,
    );

    expect(result.added).toBe(1);
    expect(repo.getMessageByUid(accountId, target.path, target.uidValidity, 51)).not.toBeNull();
    expect(repo.getMessageByUid(accountId, target.path, target.uidValidity, 40)).toBeNull();
  });

  test("checks the known UIDs in batches when the folder is too large to scan", async () => {
    const target = folder("bulk", 77);
    const db = getDb();
    const threadId = repo.createThread({
      accountId,
      subject: "大文件夹",
      snippet: "",
      date: new Date("2026-12-05T08:00:00Z").toISOString(),
    });
    db.transaction(() => {
      const insert = db.query(
        `INSERT INTO message (
           account_id, mailbox_path, role, uid, uid_validity, thread_id, subject,
           date_received, sort_date, created_at
         ) VALUES (?, ?, 'inbox', ?, ?, ?, 'bulk', ?, ?, ?)`,
      );
      const now = new Date().toISOString();
      for (let uid = 1; uid <= 5_001; uid += 1) {
        insert.run(accountId, target.path, uid, target.uidValidity, threadId, now, now, now);
      }
      // The one message the server reports as read.
      db.query("UPDATE message SET is_unread = 1 WHERE mailbox_path = ? AND uid = 4_001").run(
        target.path,
      );
    })();
    repo.upsertMailboxState({
      accountId,
      path: target.path,
      uidValidity: target.uidValidity,
      uidNext: 5_002,
      highestModSeq: 0,
      existsCount: 5_001,
      lastSyncedAt: new Date().toISOString(),
    });

    const calls: FetchCall[] = [];
    const client = {
      mailbox: { path: target.path, uidValidity: target.uidValidity, exists: 5_001 },
      capabilities: new Set<string>(),
      async getMailboxLock(path: string) {
        return { path, release() {} };
      },
      async search() {
        throw new Error("a folder this large must not be listed");
      },
      fetch: async function* (range: string | number[]) {
        calls.push({ range });
        if (Array.isArray(range) && range.includes(4_001)) {
          yield { uid: 4_001, flags: new Set(["\\Seen"]) };
        }
      },
    } as unknown as Parameters<typeof reconcileMailboxFlags>[0]["client"];
    const result = await reconcileMailboxFlags({ accountId, client, role: "inbox" }, target.path);

    expect(result.expungesChecked).toBe(false);
    expect(calls).toHaveLength(11);
    expect(calls.every((call) => Array.isArray(call.range))).toBe(true);
    expect(calls[0].range).toHaveLength(500);
    expect(result.changed).toBe(1);
    expect(repo.getMessageByUid(accountId, target.path, target.uidValidity, 4_001)!.is_unread).toBe(0);
    // A partial answer must never be read as proof that a message is gone.
    expect(result.removed).toBe(0);
    expect(repo.getMessageByUid(accountId, target.path, target.uidValidity, 1)).not.toBeNull();
  });
});
