import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ImapFlow } from "imapflow";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { AccountRuntime } from "../src/imap/manager.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-sync-events-"));
const accountId = crypto.randomUUID();

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "events@example.com",
    display_name: "Events",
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
      to: [{ address: "events@example.com" }],
    },
  };
}

/**
 * Minimal INBOX client. `server` stands in for the mail server, so a test can
 * deliver new mail between two syncs the way an IDLE push or a poll does.
 */
function inboxClient(server: { uids: number[]; uidNext: number }): ImapFlow {
  return {
    get mailbox() {
      return {
        path: "INBOX",
        exists: server.uids.length,
        uidValidity: 7,
        uidNext: server.uidNext,
      };
    },
    getMailboxLock: async () => ({ release() {} }),
    fetch: async function* (range: string) {
      const start = Number(String(range).split(":")[0]);
      for (const uid of server.uids) if (uid >= start) yield message(uid);
    },
  } as unknown as ImapFlow;
}

function runtimeWith(client: ImapFlow) {
  const events: Array<Record<string, unknown>> = [];
  const runtime = new AccountRuntime(repo.getAccountRow(accountId)!, (event) => {
    events.push(event);
  });
  runtime.client = client;
  return { runtime, events };
}

const mailEvents = (events: Array<Record<string, unknown>>) =>
  events.filter((event) => event.type === "mail");

describe("sync events", () => {
  test("a sync that stores new mail announces it", async () => {
    const server = { uids: [1], uidNext: 2 };
    const { runtime, events } = runtimeWith(inboxClient(server));

    const result = await runtime.syncMailbox("INBOX", 10);

    expect(result.added).toBe(1);
    expect(mailEvents(events)).toEqual([{ type: "mail", accountId, added: 1 }]);
  });

  test("a sync that stores nothing new stays quiet", async () => {
    const server = { uids: [1], uidNext: 2 };
    const { runtime, events } = runtimeWith(inboxClient(server));
    await runtime.syncMailbox("INBOX", 10);
    events.length = 0;

    const result = await runtime.syncMailbox("INBOX", 10);

    expect(result.added).toBe(0);
    expect(mailEvents(events)).toEqual([]);
  });

  test("mail delivered after the first sync is announced too", async () => {
    const server = { uids: [1], uidNext: 2 };
    const { runtime, events } = runtimeWith(inboxClient(server));
    await runtime.syncMailbox("INBOX", 10);
    events.length = 0;

    // What an IDLE push or a poll sees: one more message in INBOX.
    server.uids = [1, 2];
    server.uidNext = 3;
    const result = await runtime.syncMailbox("INBOX", 10);

    expect(result.added).toBe(1);
    expect(mailEvents(events)).toEqual([{ type: "mail", accountId, added: 1 }]);
  });
});
