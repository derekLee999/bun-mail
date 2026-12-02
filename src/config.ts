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

export const POLL_INTERVAL_MS = Number(
  process.env.BUN_MAIL_POLL_MS ?? 60_000,
);

// How many headers to ingest on the first sync of a mailbox. New mail after
// that is always incremental, so this only bounds the initial backfill.
export const INITIAL_HEADER_LIMIT = Number(
  process.env.BUN_MAIL_HEADER_LIMIT ?? 2_000,
);

function resolveWebDist(): string {
  const candidates = [
    join(import.meta.dir, "..", "web", "dist"),
    join(process.cwd(), "web", "dist"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

export const WEB_DIST = resolveWebDist();