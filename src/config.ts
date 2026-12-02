import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const APP_NAME = "Bun Mail";
export const APP_VERSION = "0.1.0";
export const KEYCHAIN_SERVICE = "com.bunmail.desktop";

export const PORT = Number(process.env.BUN_MAIL_PORT ?? 43117);
export const HOST = "127.0.0.1";

export const DATA_DIR =
  process.env.BUN_MAIL_DATA_DIR ??
  join(homedir(), "Library", "Application Support", "BunMail");

export const DB_PATH = join(DATA_DIR, "mail.db");
export const ATTACHMENTS_DIR = join(DATA_DIR, "attachments");

// IMAP IDLE is the primary "new mail" trigger. Polling is a safety net for
// servers that do not advertise IDLE and for servers that silently drop it.
export const IDLE_ENABLED = process.env.BUN_MAIL_IDLE !== "0";
export const IDLE_DELAY_MS = Number(
  process.env.BUN_MAIL_IDLE_DELAY_MS ?? 1_000,
);
export const MAX_IDLE_MS = Number(
  process.env.BUN_MAIL_MAX_IDLE_MS ?? 25 * 60_000,
);
export const POLL_INTERVAL_MS = Number(
  process.env.BUN_MAIL_POLL_MS ?? (IDLE_ENABLED ? 10 * 60_000 : 60_000),
);

// How many headers to ingest on the first sync of a mailbox. New mail after
// that is always incremental, so this only bounds the initial backfill.
export const INITIAL_HEADER_LIMIT = Number(
  process.env.BUN_MAIL_HEADER_LIMIT ?? 2_000,
);

// Sent/Drafts/Trash are synced in the background after INBOX, but only the
// most recent window: users expect them to be populated, not to wait for a
// full archive download.
export const BACKGROUND_SYNC = process.env.BUN_MAIL_BACKGROUND_SYNC !== "0";
export const SECONDARY_HEADER_LIMIT = Number(
  process.env.BUN_MAIL_SECONDARY_LIMIT ?? 300,
);

function resolveWebDist(): string {
  const candidates = [
    join(import.meta.dir, "..", "web", "dist"),
    join(process.cwd(), "web", "dist"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

export const WEB_DIST = resolveWebDist();