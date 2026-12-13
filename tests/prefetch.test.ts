import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ImapFlow, MessageStructureObject } from "imapflow";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import {
  fetchAttachmentPart,
  fetchRawSource,
  fetchStructure,
  fetchTextBody,
  storeAttachmentPart,
  storeTextBody,
} from "../src/imap/prefetch.ts";
import { attachmentParts } from "../src/imap/structure.ts";
import { ingestMessage, syncMailbox } from "../src/imap/sync.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-prefetch-"));
const accountId = crypto.randomUUID();

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  repo.insertAccount({
    id: accountId,
    email: "prefetch@example.com",
    display_name: "Prefetch",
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

const mixed: MessageStructureObject = {
  type: "multipart/mixed",
  childNodes: [
    {
      type: "multipart/alternative",
      part: "1",
      childNodes: [
        { part: "1.1", type: "text/plain", encoding: "quoted-printable", size: 20 },
        { part: "1.2", type: "text/html", encoding: "base64", size: 40, parameters: { charset: "utf-8" } },
      ],
    },
    {
      part: "2",
      type: "application/pdf",
      encoding: "base64",
      size: 4000,
      disposition: "attachment",
      dispositionParameters: { filename: "invoice.pdf" },
    },
  ],
};

function ingest(uid: number, bodyStructure?: MessageStructureObject, path = "INBOX") {
  return ingestMessage({
    accountId,
    mailboxPath: path,
    role: path === "INBOX" ? "inbox" : "custom",
    uidValidity: 9,
    msg: {
      uid,
      size: 4096,
      flags: new Set<string>(),
      internalDate: new Date(`2026-12-05T08:0${uid}:00Z`),
      envelope: {
        subject: `mail ${uid}`,
        messageId: `<m${uid}@example.com>`,
        from: [{ name: "张三", address: "zhangsan@example.com" }],
        to: [{ address: "prefetch@example.com" }],
      },
      bodyStructure,
    },
  });
}

/** Serves the requested parts and records what was asked for. */
function fakeClient(parts: Record<string, string>) {
  const requested: string[][] = [];
  const client = {
    fetchOne: async (_uid: number, query: { bodyParts?: string[] }) => {
      const ids = query.bodyParts ?? [];
      requested.push(ids);
      const bodyParts = new Map<string, Buffer>();
      for (const id of ids) {
        if (parts[id] !== undefined) bodyParts.set(id, Buffer.from(parts[id]!, "latin1"));
      }
      return { bodyParts };
    },
  } as unknown as ImapFlow;
  return { client, requested };
}

describe("prefetching the body text", () => {
  test("asks only for the text parts and decodes them", async () => {
    const id = ingest(1, mixed);
    const row = repo.getMessageRow(id)!;
    const { client, requested } = fakeClient({
      "1.1": "hello=20world=\r\n",
      "1.2": Buffer.from("<p>你好</p>").toString("base64"),
      "2": Buffer.from("%PDF-1.4").toString("base64"),
    });

    const body = await fetchTextBody(client, row);

    // The HTML part first, then the plain-text one; the file is not requested.
    expect(requested).toEqual([["1.2", "1.1"]]);
    expect(body?.text).toBe("hello world");
    expect(body?.html).toBe("<p>你好</p>");
  });

  test("stores the body and lists the attachment without its file", async () => {
    const id = ingest(2, mixed);
    const row = repo.getMessageRow(id)!;
    const { client } = fakeClient({
      "1.1": "plain",
      "1.2": Buffer.from("<p>html</p>").toString("base64"),
    });
    const body = await fetchTextBody(client, row);

    storeTextBody(row, body!);

    expect(repo.getMessageBody(id)).toEqual({ html: "<p>html</p>", text: "plain" });
    expect(repo.getMessageRow(id)?.body_state).toBe(1);
    expect(repo.getMessageRow(id)?.snippet).toContain("plain");
    const attachments = repo.listAttachments(id);
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({
      part_id: "2",
      filename: "invoice.pdf",
      mime_type: "application/pdf",
      // 4000 base64 bytes carry about 3000.
      size: 3000,
      is_inline: 0,
      local_path: null,
    });
  });

  test("a message without a known structure is left alone", async () => {
    const id = ingest(3);
    const { client, requested } = fakeClient({ "1": "text" });
    expect(await fetchTextBody(client, repo.getMessageRow(id)!)).toBeNull();
    expect(requested).toEqual([]);
  });

  test("a body without any text part is not stored", async () => {
    const id = ingest(4, {
      type: "multipart/mixed",
      childNodes: [{ part: "1", type: "application/pdf", encoding: "base64", size: 10, disposition: "attachment" }],
    });
    const { client } = fakeClient({ "1": "x" });
    expect(await fetchTextBody(client, repo.getMessageRow(id)!)).toBeNull();
    expect(repo.getMessageRow(id)?.body_state).toBe(0);
  });
});

describe("downloading an attachment on demand", () => {
  test("fetches one part and writes it next to the message", async () => {
    const id = ingest(5, mixed);
    const row = repo.getMessageRow(id)!;
    const { client, requested } = fakeClient({
      "1.1": "plain",
      "1.2": Buffer.from("<p>html</p>").toString("base64"),
      "2": Buffer.from("%PDF-1.4 invoice").toString("base64"),
    });
    storeTextBody(row, (await fetchTextBody(client, row))!);
    const attachment = repo.listAttachments(id)[0]!;

    const content = await fetchAttachmentPart(client, row, attachment);
    const root = mkdtempSync(join(tmpdir(), "bunmail-attachments-"));
    const localPath = storeAttachmentPart(accountId, row, attachment, content!, root);

    expect(requested.at(-1)).toEqual(["2"]);
    expect(readFileSync(localPath, "utf8")).toBe("%PDF-1.4 invoice");
    const stored = repo.getAttachment(attachment.id)!;
    expect(stored.local_path).toBe(localPath);
    expect(stored.size).toBe(16);
    rmSync(root, { recursive: true, force: true });
  });

  test("a part the structure does not know is reported as missing", async () => {
    const id = ingest(6, mixed);
    const row = repo.getMessageRow(id)!;
    const { client } = fakeClient({ "2": "x" });
    expect(
      await fetchAttachmentPart(client, row, {
        id: 1,
        message_id: id,
        part_id: "9",
        filename: "x",
        mime_type: "application/octet-stream",
        size: 0,
        content_id: null,
        is_inline: 0,
        local_path: null,
      }),
    ).toBeNull();
  });
});

describe("header sync with BODYSTRUCTURE", () => {
  test("stores the structure and marks attachments before the mail is opened", async () => {
    const ranges: string[] = [];
    const client = {
      mailbox: { path: "Archive", exists: 1, uidValidity: 9, uidNext: 20 },
      getMailboxLock: async () => ({ release() {} }),
      fetch: async function* (range: string) {
        ranges.push(range);
        yield {
          uid: 19,
          size: 4096,
          flags: new Set<string>(),
          internalDate: new Date("2026-12-05T09:00:00Z"),
          envelope: { subject: "with file", messageId: "<m19@example.com>" },
          bodyStructure: mixed,
        };
      },
    } as unknown as Parameters<typeof syncMailbox>[0]["client"];

    const result = await syncMailbox({ accountId, client, role: "archive" }, "Archive");
    expect(result.added).toBe(1);
    const row = repo.getMessageByUid(accountId, "Archive", 9, 19)!;
    expect(row.has_attachment).toBe(1);
    expect(row.structure_json).toContain('"invoice.pdf"');
  });

  test("only INBOX messages without a body are offered for prefetch", async () => {
    const withStructure = ingest(7, mixed);
    const withoutStructure = ingest(8);
    const offered = repo.listInboxMessagesWithoutBody(accountId, 30).map((row) => row.id);
    expect(offered).toContain(withStructure);
    // Mail stored before the structure was kept is offered too.
    expect(offered).toContain(withoutStructure);
    // A message from another folder is not.
    expect(offered).not.toContain(repo.getMessageByUid(accountId, "Archive", 9, 19)!.id);

    const { client } = fakeClient({ "1.1": "plain", "1.2": Buffer.from("<p>x</p>").toString("base64") });
    storeTextBody(repo.getMessageRow(withStructure)!, (await fetchTextBody(client, repo.getMessageRow(withStructure)!))!);
    expect(repo.listInboxMessagesWithoutBody(accountId, 30).map((row) => row.id)).not.toContain(withStructure);
    expect(repo.listInboxMessagesWithoutBody(accountId, 1)).toHaveLength(1);
  });

  test("the structure of older mail is fetched on demand", async () => {
    const id = ingest(9);
    const row = repo.getMessageRow(id)!;
    const client = {
      fetchOne: async (_uid: number, query: { bodyStructure?: boolean }) =>
        query.bodyStructure ? { bodyStructure: mixed } : false,
    } as unknown as ImapFlow;

    const parts = await fetchStructure(client, row);
    expect(parts?.map((part) => part.id)).toEqual(["1.1", "1.2", "2"]);
    repo.setMessageStructure(id, JSON.stringify(parts), attachmentParts(parts!).length > 0);

    const updated = repo.getMessageRow(id)!;
    expect(updated.has_attachment).toBe(1);
    expect(updated.structure_json).toContain("invoice.pdf");
  });
});

describe("exporting the original message", () => {
  /** A server that answers the raw-source fetch, and remembers the query. */
  function sourceClient(source: Buffer | null) {
    const queries: Array<Record<string, unknown>> = [];
    const client = {
      fetchOne: async (_uid: number, query: Record<string, unknown>) => {
        queries.push(query);
        return source ? { source } : {};
      },
    } as unknown as ImapFlow;
    return { client, queries };
  }

  test("asks for the source and returns it untouched", async () => {
    const id = ingest(1, mixed);
    const row = repo.getMessageRow(id)!;
    const raw = Buffer.from(
      "From: sender@example.com\r\nSubject: =?utf-8?B?6aqM6K+B56CB?=\r\n\r\nbody\r\n",
      "latin1",
    );
    const { client, queries } = sourceClient(raw);

    const result = await fetchRawSource(client, row);
    expect(result?.equals(raw)).toBe(true);
    expect(queries[0]).toMatchObject({ source: true });
  });

  test("a message the server dropped yields null", async () => {
    const id = ingest(1, mixed);
    const row = repo.getMessageRow(id)!;
    const { client } = sourceClient(null);
    expect(await fetchRawSource(client, row)).toBeNull();
  });
});
