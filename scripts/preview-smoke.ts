/**
 * Manual smoke test for list previews and background Sent/Drafts/Trash sync.
 *
 * Requires GreenMail (see scripts/idle-smoke.ts) on 127.0.0.1:3143.
 * Run: bun run scripts/preview-smoke.ts
 */
import { ImapFlow } from "imapflow";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, getDb, initDb } from "../src/db/index.ts";
import { getAccountRow, insertAccount } from "../src/db/repo.ts";
import { AccountRuntime } from "../src/imap/manager.ts";

const HOST = "127.0.0.1";
const PORT = 3143;

const dir = mkdtempSync(join(tmpdir(), "bunmail-preview-"));
initDb(join(dir, "mail.db"));

const accountId = "preview-smoke";
insertAccount({
  id: accountId,
  email: "test@localhost",
  display_name: "GreenMail",
  provider: "gmail",
  color: "#2f5fd0",
  sort_order: 0,
  created_at: new Date().toISOString(),
});
const account = getAccountRow(accountId)!;

const admin = new ImapFlow({
  host: HOST,
  port: PORT,
  secure: false,
  tls: undefined,
  auth: { user: "test", pass: "test" },
  logger: false,
});
await admin.connect();
for (const folder of ["Sent", "Drafts", "Trash"]) {
  try {
    await admin.mailboxCreate(folder);
  } catch {
    // already exists from a previous run
  }
}

const sentRaw = [
  "From: test@localhost",
  "To: someone@example.com",
  "Subject: Sent preview",
  "Date: " + new Date().toUTCString(),
  "Message-ID: <sent-" + Date.now() + "@example.com>",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "这是已发送文件夹里的一封邮件。",
].join("\r\n");
await admin.append("Sent", Buffer.from(sentRaw), []);

const textRaw = [
  "From: sender@example.com",
  "To: test@localhost",
  "Subject: 纯文本预览",
  "Date: " + new Date().toUTCString(),
  "Message-ID: <text-" + Date.now() + "@example.com>",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "这是纯文本正文，用于验证列表预览。",
].join("\r\n");
await admin.append("INBOX", Buffer.from(textRaw), []);

const htmlRaw = [
  "From: sender@example.com",
  "To: test@localhost",
  "Subject: HTML 预览",
  "Date: " + new Date().toUTCString(),
  "Message-ID: <html-" + Date.now() + "@example.com>",
  "MIME-Version: 1.0",
  'Content-Type: multipart/alternative; boundary="alt-boundary"',
  "",
  "--alt-boundary",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "这是 multipart 里的纯文本版本。",
  "--alt-boundary",
  "Content-Type: text/html; charset=utf-8",
  "",
  "<p>这是 HTML 版本。</p>",
  "--alt-boundary--",
].join("\r\n");
await admin.append("INBOX", Buffer.from(htmlRaw), []);
await admin.logout();

const runtime = new AccountRuntime(
  account,
  () => {},
  {
    host: HOST,
    port: PORT,
    secure: false,
    tls: undefined,
    auth: { user: "test", pass: "test" },
    autoIdleDelay: 500,
  },
  "test",
);

function count(path?: string): number {
  const row = path
    ? (getDb()
        .query("SELECT COUNT(*) AS n FROM message WHERE mailbox_path = ?")
        .get(path) as { n: number })
    : (getDb().query("SELECT COUNT(*) AS n FROM message").get() as { n: number });
  return row.n;
}

async function waitFor(condition: () => boolean, timeoutMs: number, label: string) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (condition()) return Date.now() - started;
    await Bun.sleep(100);
  }
  throw new Error(`timeout waiting for ${label}`);
}

try {
  runtime.start();
  await waitFor(
    () => runtime.status.state === "idle" && runtime.status.mode === "idle",
    20_000,
    "IDLE",
  );

  const inboxCount = await waitFor(() => count("INBOX") >= 2, 10_000, "INBOX messages");
  const sentCount = await waitFor(() => count("Sent") >= 1, 20_000, "background Sent sync");
  console.log(`INBOX synced in ${inboxCount} ms; Sent background sync in ${sentCount} ms`);

  const inboxRows = getDb()
    .query("SELECT id, thread_id, subject FROM message WHERE mailbox_path = 'INBOX'")
    .all() as Array<{ id: number; thread_id: number; subject: string }>;
  const results = await runtime.fillPreviews(inboxRows.map((row) => row.id));
  console.log("previews:", results);

  for (const row of inboxRows) {
    const message = getDb()
      .query("SELECT snippet FROM message WHERE id = ?")
      .get(row.id) as { snippet: string };
    if (!message.snippet) throw new Error(`missing preview for ${row.subject}`);
  }

  const sentRows = getDb()
    .query("SELECT id FROM message WHERE mailbox_path = 'Sent'")
    .all() as Array<{ id: number }>;
  const sentPreviews = await runtime.fillPreviews(sentRows.map((row) => row.id));
  console.log("sent previews:", sentPreviews);
  if (!sentPreviews.length) throw new Error("Sent preview not generated");

  console.log("OK");
} finally {
  runtime.stop();
  closeDb();
  rmSync(dir, { recursive: true, force: true });
}