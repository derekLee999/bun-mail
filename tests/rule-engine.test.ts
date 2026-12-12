import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MailboxRole } from "../shared/types.ts";
import { closeDb, getDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { AccountRuntime } from "../src/imap/manager.ts";
import { ingestMessage } from "../src/imap/sync.ts";
import { createRule, deleteRule, listRules, setRuleCursor } from "../src/rules.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-rules-"));
const accountId = crypto.randomUUID();

const inbox = "INBOX";
const quotes = "报价";
const archive = "归档";

const validity: Record<string, number> = {
  [inbox]: 61,
  [quotes]: 62,
  [archive]: 63,
};

interface Call {
  op: "lock" | "move" | "copy" | "flags-add" | "flags-remove" | "delete" | "search";
  uid?: number;
  path?: string;
}

interface FakeConfig {
  /** The body the fake client hands out for a message. */
  body?: string;
  /** The mail a fetch of the inbox hands out. */
  messages?: Array<Record<string, unknown>>;
}

/** A stand-in for the IMAP client that records what the rules ask of it. */
function fakeClient(calls: Call[], config: FakeConfig = {}) {
  let nextUid = 9_000;
  const client = {
    mailbox: {
      path: inbox,
      uidValidity: validity[inbox],
      uidNext: 1_000,
      exists: (config.messages ?? []).length,
    },
    capabilities: new Set<string>(),
    async getMailboxLock(path: string) {
      calls.push({ op: "lock", path });
      client.mailbox = {
        path,
        uidValidity: validity[path] ?? 1,
        uidNext: 1_000,
        exists: (config.messages ?? []).length,
      };
      return { path, release() {} };
    },
    async mailboxOpen(path: string) {
      client.mailbox = {
        path,
        uidValidity: validity[path] ?? 1,
        uidNext: 1_000,
        exists: (config.messages ?? []).length,
      };
    },
    async messageMove(uid: number, destination: string) {
      calls.push({ op: "move", uid, path: destination });
      return {
        path: client.mailbox.path,
        destination,
        uidValidity: BigInt(validity[destination] ?? 1),
        uidMap: new Map([[uid, nextUid++]]),
      };
    },
    async messageCopy(uid: number, destination: string) {
      calls.push({ op: "copy", uid, path: destination });
      return {
        path: client.mailbox.path,
        destination,
        uidValidity: BigInt(validity[destination] ?? 1),
        uidMap: new Map([[uid, nextUid++]]),
      };
    },
    async messageFlagsAdd(uid: number | number[], flags: string[]) {
      calls.push({ op: "flags-add", uid: uid as number, path: flags.join(",") });
      return true;
    },
    async messageFlagsRemove(uid: number | number[], flags: string[]) {
      calls.push({ op: "flags-remove", uid: uid as number, path: flags.join(",") });
      return true;
    },
    async messageDelete(uid: number | number[]) {
      calls.push({ op: "delete", uid: uid as number });
      return true;
    },
    async search() {
      calls.push({ op: "search" });
      // The uids that are still on the server; a mail that is not in here was
      // deleted there.
      return (config.messages ?? []).map((message) => Number(message.uid));
    },
    async fetchOne(uid: number) {
      if (config.body) {
        return {
          bodyParts: new Map([["1", new TextEncoder().encode(config.body)]]),
          headers: new Map(),
        };
      }
      return true;
    },
    fetch: async function* () {
      for (const message of config.messages ?? []) {
        yield message;
      }
    },
  };
  return client;
}

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "rules@163.com",
    display_name: "规则",
    provider: "163",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
  repo.replaceMailboxes(accountId, [
    { path: inbox, name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
    { path: quotes, name: "报价", role: "custom", delimiter: "/", subscribed: true },
    { path: archive, name: "归档", role: "archive", delimiter: "/", subscribed: true },
  ]);
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

let nextUid = 1;

/** Puts one message into a folder of the test account. */
function ingest(input: {
  path: string;
  role: MailboxRole;
  subject: string;
  from?: string;
  account?: string;
}) {
  const uid = nextUid++;
  const messageId = `<rule-${uid}@example.com>`;
  const id = ingestMessage({
    accountId: input.account ?? accountId,
    mailboxPath: input.path,
    role: input.role,
    uidValidity: validity[input.path] ?? 61,
    msg: {
      uid,
      size: 100,
      flags: new Set<string>(),
      internalDate: new Date("2026-12-05T08:00:00Z"),
      envelope: {
        subject: input.subject,
        messageId,
        from: [{ address: input.from ?? "sales@example.com" }],
        to: [{ address: "rules@163.com" }],
      },
    },
  });
  return { id, uid };
}

function makeRuntime(calls: Call[], config: FakeConfig = {}) {
  const runtime = new AccountRuntime(repo.getAccountRow(accountId)!, () => {});
  runtime.client = fakeClient(calls, config) as never;
  return runtime;
}

describe("filing rules", () => {
  test("mail that matches a rule is moved out of the inbox", async () => {
    const mail = ingest({ path: inbox, role: "inbox", subject: "2024 年度报价单" });
    const rule = createRule(accountId, {
      name: "报价单",
      targetPath: quotes,
      keepInInbox: false,
      conditions: [{ field: "subject", value: "报价" }],
    });
    const calls: Call[] = [];
    const runtime = makeRuntime(calls);
    const result = await runtime.applyRulesToInbox();

    expect(result.filed).toBe(1);
    expect(calls.filter((call) => call.op === "move")).toEqual([
      { op: "move", uid: mail.uid, path: quotes },
    ]);
    // The mail left the inbox, and the local index knows where it went.
    const row = repo.getMessageRow(mail.id)!;
    expect(row.mailbox_path).toBe(quotes);
    expect(row.in_inbox).toBe(0);

    deleteRule(rule.id);
  });

  test("mail that matches a rule stays in the inbox when it is copied", async () => {
    const mail = ingest({ path: inbox, role: "inbox", subject: "发票" });
    const rule = createRule(accountId, {
      name: "发票",
      targetPath: archive,
      keepInInbox: true,
      conditions: [{ field: "subject", value: "发票" }],
    });
    const calls: Call[] = [];
    const runtime = makeRuntime(calls);
    const result = await runtime.applyRulesToInbox();

    expect(result.filed).toBe(1);
    expect(calls.filter((call) => call.op === "copy")).toEqual([
      { op: "copy", uid: mail.uid, path: archive },
    ]);
    expect(calls.filter((call) => call.op === "move")).toEqual([]);
    // The copy was filed, but the mail is still in the inbox.
    expect(repo.getMessageRow(mail.id)!.mailbox_path).toBe(inbox);

    deleteRule(rule.id);
  });

  test("mail that matches no rule is left alone", async () => {
    const mail = ingest({ path: inbox, role: "inbox", subject: "午餐" });
    const rule = createRule(accountId, {
      name: "报价单",
      targetPath: quotes,
      conditions: [{ field: "subject", value: "报价" }],
    });
    const calls: Call[] = [];
    const runtime = makeRuntime(calls);
    const result = await runtime.applyRulesToInbox();

    expect(result.filed).toBe(0);
    expect(calls.filter((call) => call.op === "move" || call.op === "copy")).toEqual([]);
    expect(repo.getMessageRow(mail.id)!.mailbox_path).toBe(inbox);

    deleteRule(rule.id);
  });

  test("a rule that is switched off files nothing", async () => {
    const mail = ingest({ path: inbox, role: "inbox", subject: "报价" });
    const rule = createRule(accountId, {
      name: "关着的规则",
      enabled: false,
      targetPath: quotes,
      conditions: [{ field: "subject", value: "报价" }],
    });
    const calls: Call[] = [];
    const runtime = makeRuntime(calls);
    const result = await runtime.applyRulesToInbox();

    expect(result.filed).toBe(0);
    expect(calls.filter((call) => call.op === "move" || call.op === "copy")).toEqual([]);
    expect(repo.getMessageRow(mail.id)!.mailbox_path).toBe(inbox);

    deleteRule(rule.id);
  });

  test("only the mail of the account is filed", async () => {
    // Start with an empty inbox, so only the mail of this test is left.
    repo.deleteMessagesForMailbox(accountId, inbox);
    const rule = createRule(accountId, {
      name: "报价单",
      targetPath: quotes,
      conditions: [{ field: "subject", value: "报价" }],
    });
    const otherId = crypto.randomUUID();
    repo.insertAccount({
      id: otherId,
      email: "other@163.com",
      display_name: "别人",
      provider: "163",
      color: "#d93a3a",
      sort_order: 1,
      created_at: new Date().toISOString(),
    });
    repo.replaceMailboxes(otherId, [
      { path: inbox, name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
    ]);
    const mail = ingest({ path: inbox, role: "inbox", subject: "报价", account: otherId });

    const calls: Call[] = [];
    const runtime = makeRuntime(calls);
    const result = await runtime.applyRulesToInbox();
    expect(result.filed).toBe(0);
    expect(
      calls.filter(
        (call) => (call.op === "move" || call.op === "copy") && call.uid === mail.uid,
      ),
    ).toEqual([]);

    deleteRule(rule.id);
  });

  test("mail that arrives is filed by the rule of the account", async () => {
    repo.deleteMessagesForMailbox(accountId, inbox);
    const rule = createRule(accountId, {
      name: "报价单",
      targetPath: quotes,
      keepInInbox: false,
      conditions: [{ field: "subject", value: "报价" }],
    });
    // The inbox was synced before, so this sync brings mail that is new.
    repo.upsertMailboxState({
      accountId,
      path: inbox,
      uidValidity: validity[inbox],
      uidNext: 100,
      highestModSeq: 0,
      existsCount: 0,
      lastSyncedAt: new Date().toISOString(),
    });
    const calls: Call[] = [];
    const uid = 777;
    const runtime = makeRuntime(calls, {
      messages: [
        {
          uid,
          size: 100,
          flags: new Set<string>(),
          internalDate: new Date("2026-12-05T08:00:00Z"),
          envelope: {
            subject: "新的报价单",
            messageId: "<new-quote@example.com>",
            from: [{ address: "sales@example.com" }],
            to: [{ address: "rules@163.com" }],
          },
        },
      ],
    });
    await runtime.syncMailbox(inbox);

    expect(calls.filter((call) => call.op === "move")).toEqual([
      { op: "move", uid, path: quotes },
    ]);
    deleteRule(rule.id);
  });

  test("the first sync of the inbox leaves the mail that was already there alone", async () => {
    repo.deleteMessagesForMailbox(accountId, inbox);
    // Without a stored state this is the first sync of the folder: the mail it
    // fetches is a backfill, not mail that just arrived.
    getDb()
      .query("DELETE FROM mailbox_state WHERE account_id = ? AND path = ?")
      .run(accountId, inbox);
    setRuleCursor(accountId, 0);
    const rule = createRule(accountId, {
      name: "报价单",
      targetPath: quotes,
      keepInInbox: false,
      conditions: [{ field: "subject", value: "报价" }],
    });
    const calls: Call[] = [];
    const runtime = makeRuntime(calls, {
      messages: [
        {
          uid: 888,
          size: 100,
          flags: new Set<string>(),
          internalDate: new Date("2026-12-05T08:00:00Z"),
          envelope: {
            subject: "早就收到的报价单",
            messageId: "<old-quote@example.com>",
            from: [{ address: "sales@example.com" }],
            to: [{ address: "rules@163.com" }],
          },
        },
      ],
    });
    await runtime.syncMailbox(inbox);

    // The backfilled mail stays in the inbox; a rule files mail by hand.
    expect(calls.filter((call) => call.op === "move")).toEqual([]);
    expect(repo.listMessagesForMailbox(accountId, inbox).length).toBe(1);

    deleteRule(rule.id);
  });

  test("a rule that looks at the body fetches the body of the mail", async () => {
    repo.deleteMessagesForMailbox(accountId, inbox);
    const mail = ingest({ path: inbox, role: "inbox", subject: "一封普通的信" });
    const rule = createRule(accountId, {
      name: "正文里有报价",
      targetPath: quotes,
      keepInInbox: false,
      conditions: [{ field: "body", value: "报价" }],
    });
    const calls: Call[] = [];
    const runtime = makeRuntime(calls, { body: "正文里提到了报价单" });
    const result = await runtime.applyRulesToInbox();

    expect(result.filed).toBe(1);
    expect(calls.filter((call) => call.op === "move")).toEqual([
      { op: "move", uid: mail.uid, path: quotes },
    ]);

    deleteRule(rule.id);
  });

  test("the rules of an account are listed and removed with it", () => {
    const rule = createRule(accountId, {
      name: "报价单",
      targetPath: quotes,
      conditions: [{ field: "subject", value: "报价" }],
    });
    expect(listRules(accountId).map((item) => item.id)).toContain(rule.id);
    deleteRule(rule.id);
    expect(listRules(accountId).map((item) => item.id)).not.toContain(rule.id);
  });
});
