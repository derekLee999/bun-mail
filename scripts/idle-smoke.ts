/**
 * Manual IMAP IDLE smoke test against GreenMail.
 *
 * 1. Download greenmail-standalone and run it:
 *    java -Dgreenmail.setup.test.all -Dgreenmail.users=test:test@localhost \
 *      -Dgreenmail.hostname=127.0.0.1 -jar greenmail-standalone.jar
 * 2. bun run scripts/idle-smoke.ts
 *
 * A second IMAP session APPENDs a message while the runtime sits in IDLE. The
 * test asserts that it reaches SQLite through the IDLE event path well before
 * the polling fallback (10 minutes).
 */
import { ImapFlow } from "imapflow";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, getDb, initDb } from "../src/db/index.ts";
import { getAccountRow, insertAccount } from "../src/db/repo.ts";
import { AccountRuntime } from "../src/imap/manager.ts";

const HOST = process.env.GREENMAIL_HOST ?? "127.0.0.1";
const IMAP_PORT = Number(process.env.GREENMAIL_IMAP_PORT ?? 3143);

const dir = mkdtempSync(join(tmpdir(), "bunmail-idle-"));
initDb(join(dir, "mail.db"));

const accountId = "idle-smoke";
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

const runtime = new AccountRuntime(
  account,
  (event) => {
    if (event.type === "status") {
      const status = event.status as { state: string; mode?: string; message?: string };
      console.log(`[status] ${status.state}${status.mode ? ` (${status.mode})` : ""}${status.message ? `: ${status.message}` : ""}`);
    }
  },
  {
    host: HOST,
    port: IMAP_PORT,
    secure: false,
    tls: undefined,
    auth: { user: "test", pass: "test" },
    autoIdleDelay: 500,
  },
  "test",
);

function countMessages(): number {
  const row = getDb().query("SELECT COUNT(*) AS n FROM message").get() as { n: number };
  return row.n;
}

async function waitFor(condition: () => boolean, timeoutMs: number, label: string) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (condition()) return;
    await Bun.sleep(100);
  }
  throw new Error(`timeout waiting for ${label}`);
}

try {
  runtime.start();
  await waitFor(
    () => runtime.status.state === "idle" && runtime.status.mode === "idle",
    20_000,
    "IDLE connection",
  );
  console.log(`connected; mode=${runtime.status.mode}; idling=${runtime.client?.idling}`);

  const before = countMessages();
  const subject = `IDLE smoke ${Date.now()}`;
  const sender = new ImapFlow({
    host: HOST,
    port: IMAP_PORT,
    secure: false,
    tls: undefined,
    auth: { user: "test", pass: "test" },
    logger: false,
  });
  await sender.connect();
  const raw = [
    "From: sender@example.com",
    "To: test@localhost",
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <idle-${Date.now()}@example.com>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "hello over IMAP APPEND",
  ].join("\r\n");
  await sender.append("INBOX", Buffer.from(raw), []);
  await sender.logout();

  const started = Date.now();
  await waitFor(() => countMessages() > before, 15_000, "message via IDLE");
  const elapsed = Date.now() - started;

  const row = getDb()
    .query("SELECT subject, is_unread FROM message ORDER BY id DESC LIMIT 1")
    .get() as Record<string, unknown>;
  console.log(`received in ${elapsed} ms: ${JSON.stringify(row)}`);
  if (elapsed > 8_000) {
    throw new Error(`too slow for IDLE: ${elapsed} ms (polling fallback is 10 minutes)`);
  }
} finally {
  runtime.stop();
  closeDb();
  rmSync(dir, { recursive: true, force: true });
}