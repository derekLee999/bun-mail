import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { AccountRuntime } from "../src/imap/manager.ts";
import { ingestMessage, mailboxRole } from "../src/imap/sync.ts";
import { createRule, listRules } from "../src/rules.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-folders-"));
const accountId = crypto.randomUUID();

const inbox = "INBOX";
const quotes = "报价";

interface ListItem {
  path: string;
  name?: string;
  delimiter?: string;
  specialUse?: string;
  flags?: Set<string>;
}

/**
 * A stand-in for the IMAP client that keeps the folders it was told about and
 * records what the app asked of it.
 */
function fakeClient(initial: ListItem[]) {
  const calls: Array<{ op: string; path?: string; name?: string }> = [];
  let folders = [...initial];
  const client = {
    mailbox: { path: inbox, uidValidity: 61, uidNext: 1_000, exists: 0 },
    capabilities: new Set<string>(),
    async getMailboxLock(path: string) {
      client.mailbox = { path, uidValidity: 61, uidNext: 1_000, exists: 0 };
      return { path, release() {} };
    },
    async list() {
      return folders.map((item) => ({
        path: item.path,
        name: item.name ?? item.path,
        delimiter: item.delimiter ?? "/",
        specialUse: item.specialUse,
        flags: item.flags ?? new Set<string>(),
        subscribed: true,
      }));
    },
    async mailboxCreate(path: string | string[]) {
      const segments = Array.isArray(path) ? path : [path];
      const full = segments.join("/");
      calls.push({ op: "create", path: full });
      folders = [...folders, { path: full, name: segments[segments.length - 1] }];
      return { path: full };
    },
    async mailboxRename(path: string | string[], newPath: string | string[]) {
      const from = Array.isArray(path) ? path.join("/") : path;
      const to = Array.isArray(newPath) ? newPath.join("/") : newPath;
      calls.push({ op: "rename", path: from, name: to });
      folders = folders.map((item) =>
        item.path === from
          ? { ...item, path: to, name: to.split("/").pop() }
          : item.path.startsWith(from + "/")
            ? { ...item, path: to + item.path.slice(from.length) }
            : item,
      );
      return { path: to };
    },
    async mailboxDelete(path: string | string[]) {
      const full = Array.isArray(path) ? path.join("/") : path;
      calls.push({ op: "delete", path: full });
      folders = folders.filter(
        (item) => item.path !== full && !item.path.startsWith(full + "/"),
      );
      return { path: full };
    },
    async fetchOne() {
      return true;
    },
    async messageMove() {
      return true;
    },
    async messageCopy() {
      return true;
    },
    async messageFlagsAdd() {
      return true;
    },
    async messageFlagsRemove() {
      return true;
    },
    async messageDelete() {
      return true;
    },
    async search() {
      return [];
    },
    fetch: async function* () {},
  };
  return { client, calls, folders: () => folders };
}

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "folders@163.com",
    display_name: "目录",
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

/**
 * Puts the folders the fake server knows about into the local index, the way
 * a sync of the account would.
 */
function seedLocal(folders: ListItem[]) {
  repo.replaceMailboxes(
    accountId,
    folders.map((item) => ({
      path: item.path,
      name: item.name ?? item.path,
      role: mailboxRole(item.path, item.specialUse),
      delimiter: item.delimiter ?? "/",
      specialUse: item.specialUse,
      subscribed: true,
    })),
  );
}

function makeRuntime(initial: ListItem[]) {
  seedLocal(initial);
  const fake = fakeClient(initial);
  const runtime = new AccountRuntime(repo.getAccountRow(accountId)!, () => {});
  runtime.client = fake.client as never;
  return { runtime, ...fake };
}

const BASE: ListItem[] = [
  { path: inbox, name: "收件箱", specialUse: "\\inbox" },
  { path: quotes, name: "报价" },
];

describe("folders on the server", () => {
  test("a new folder is created on the server and listed", async () => {
    const { runtime, calls, folders } = makeRuntime(BASE);
    const created = await runtime.createMailbox("工作");
    expect(calls.filter((call) => call.op === "create")).toEqual([
      { op: "create", path: "工作" },
    ]);
    expect(created.path).toBe("工作");
    expect(folders().map((item) => item.path)).toContain("工作");
    // The local index knows the folder too.
    expect(
      repo.listMailboxRows(accountId).map((row) => row.path),
    ).toContain("工作");
  });

  test("a folder is created under another one", async () => {
    const { runtime, calls } = makeRuntime([...BASE, { path: "工作", name: "工作" }]);
    const created = await runtime.createMailbox("合同", "工作");
    expect(calls.filter((call) => call.op === "create")).toEqual([
      { op: "create", path: "工作/合同" },
    ]);
    expect(created.path).toBe("工作/合同");
  });

  test("a name with the delimiter in it is refused", async () => {
    const { runtime, calls } = makeRuntime(BASE);
    await expect(runtime.createMailbox("工作/合同")).rejects.toThrow();
    expect(calls.filter((call) => call.op === "create")).toEqual([]);
  });

  test("a folder is moved under another one, and its mail follows", async () => {
    const { runtime, calls } = makeRuntime([...BASE, { path: "工作", name: "工作" }]);
    const id = ingestMessage({
      accountId,
      mailboxPath: quotes,
      role: "custom",
      uidValidity: 61,
      msg: {
        uid: 41,
        size: 100,
        flags: new Set<string>(),
        internalDate: new Date("2026-12-05T08:00:00Z"),
        envelope: {
          subject: "报价",
          messageId: "<quote@example.com>",
          from: [{ address: "sales@example.com" }],
          to: [{ address: "folders@163.com" }],
        },
      },
    });
    await runtime.moveMailbox(quotes, "工作");
    expect(calls.filter((call) => call.op === "rename")).toEqual([
      { op: "rename", path: quotes, name: `工作/${quotes}` },
    ]);
    // The mail is stored under the new path.
    expect(repo.getMessageRow(id)!.mailbox_path).toBe(`工作/${quotes}`);
  });

  test("a folder cannot be moved into itself", async () => {
    const { runtime, calls } = makeRuntime([...BASE, { path: "工作", name: "工作" }]);
    await expect(runtime.moveMailbox("工作", "工作/合同")).rejects.toThrow();
    expect(calls.filter((call) => call.op === "rename")).toEqual([]);
  });

  test("a rule that files into a folder follows it when it moves", async () => {
    const { runtime } = makeRuntime([...BASE, { path: "工作", name: "工作" }]);
    const rule = createRule(accountId, {
      name: "报价单",
      targetPath: quotes,
      conditions: [{ field: "subject", value: "报价" }],
    });
    await runtime.moveMailbox(quotes, "工作");
    expect(listRules(accountId).find((item) => item.id === rule.id)?.targetPath).toBe(
      `工作/${quotes}`,
    );
  });

  test("the inbox, the sent mail and the drafts stay where they are", async () => {
    const { runtime, calls } = makeRuntime([
      { path: inbox, name: "收件箱", specialUse: "\\inbox" },
      { path: quotes, name: "报价" },
    ]);
    await expect(runtime.moveMailbox(inbox, quotes)).rejects.toThrow();
    await expect(runtime.deleteMailbox(inbox)).rejects.toThrow();
    expect(calls.filter((call) => call.op === "rename" || call.op === "delete")).toEqual([]);
  });

  test("the folders are at most two levels deep", async () => {
    const { runtime, calls } = makeRuntime([
      ...BASE,
      { path: "工作", name: "工作" },
      { path: "工作/合同", name: "合同" },
    ]);
    // A folder below another one cannot hold a folder of its own.
    await expect(runtime.createMailbox("新的", "工作/合同")).rejects.toThrow();
    // A folder that holds folders cannot be filed under another one.
    await expect(runtime.moveMailbox("工作", "报价")).rejects.toThrow();
    expect(calls.filter((call) => call.op === "create" || call.op === "rename")).toEqual([]);
  });

  test("a folder is renamed where it is", async () => {
    const { runtime, calls } = makeRuntime([
      ...BASE,
      { path: "工作", name: "工作" },
      { path: "工作/合同", name: "合同" },
    ]);
    await runtime.moveMailbox("工作/合同", "工作", "协议");
    expect(calls.filter((call) => call.op === "rename")).toEqual([
      { op: "rename", path: "工作/合同", name: "工作/协议" },
    ]);
  });

  test("the sync cursor follows a folder that was renamed", async () => {
    const { runtime } = makeRuntime([...BASE, { path: "工作", name: "工作" }]);
    repo.upsertMailboxState({
      accountId,
      path: quotes,
      uidValidity: 61,
      uidNext: 120,
      highestModSeq: 0,
      existsCount: 3,
      lastSyncedAt: new Date().toISOString(),
    });
    await runtime.moveMailbox(quotes, "工作");
    const state = repo.getMailboxState(accountId, `工作/${quotes}`);
    expect(state?.uid_next).toBe(120);
    expect(repo.getMailboxState(accountId, quotes)).toBeNull();
  });

  test("removing a folder takes the folders below it with it", async () => {
    const { runtime } = makeRuntime([
      ...BASE,
      { path: "工作", name: "工作" },
      { path: "工作/合同", name: "合同" },
    ]);
    for (const path of [quotes, "工作/合同"]) {
      ingestMessage({
        accountId,
        mailboxPath: path,
        role: "custom",
        uidValidity: 61,
        msg: {
          uid: 60 + path.length,
          size: 100,
          flags: new Set<string>(),
          internalDate: new Date("2026-12-05T08:00:00Z"),
          envelope: {
            subject: path,
            messageId: `<${path}@example.com>`,
            from: [{ address: "sales@example.com" }],
            to: [{ address: "folders@163.com" }],
          },
        },
      });
    }
    await runtime.deleteMailbox("工作");
    expect(repo.listMessagesForMailbox(accountId, "工作/合同")).toEqual([]);
  });

  test("a folder is removed from the server, with the mail in it", async () => {
    const { runtime, calls } = makeRuntime([...BASE, { path: "工作", name: "工作" }]);
    ingestMessage({
      accountId,
      mailboxPath: quotes,
      role: "custom",
      uidValidity: 61,
      msg: {
        uid: 42,
        size: 100,
        flags: new Set<string>(),
        internalDate: new Date("2026-12-05T08:00:00Z"),
        envelope: {
          subject: "报价",
          messageId: "<quote2@example.com>",
          from: [{ address: "sales@example.com" }],
          to: [{ address: "folders@163.com" }],
        },
      },
    });
    await runtime.deleteMailbox(quotes);
    expect(calls.filter((call) => call.op === "delete")).toEqual([
      { op: "delete", path: quotes },
    ]);
    // The folder and its mail are gone from the local index.
    expect(
      repo.listMailboxRows(accountId).map((row) => row.path),
    ).not.toContain(quotes);
    expect(repo.listMessagesForMailbox(accountId, quotes)).toEqual([]);
  });
});
