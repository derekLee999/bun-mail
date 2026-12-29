import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { APP_VERSION } from "../shared/version.ts";

export const APP_NAME = "Bun Mail";
export { APP_VERSION };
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

// Idle reclamation. The renderer reports when its window becomes hidden; the
// Bun sidecar then drops byte caches that only an open window can use. The
// IMAP connections stay open: they are what delivers the new mail while the
// window is closed. A threshold of 0 disables the tier.
export const HIDDEN_CACHE_TRIM_MS = Number(
  process.env.BUN_MAIL_HIDDEN_CACHE_TRIM_MS ?? 10 * 60_000,
);
export const IDLE_SWEEP_INTERVAL_MS = Number(
  process.env.BUN_MAIL_IDLE_SWEEP_MS ?? 30_000,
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

// How many of the freshly synced messages the filing rules of an account get
// to see. A rule that files mail makes more work for the server, so the batch
// is bounded; the mail that did not fit is filed by the next sync.
export const RULE_BATCH_LIMIT = Number(
  process.env.BUN_MAIL_RULE_BATCH ?? 200,
);

// How many message bodies to fetch ahead of the user, per trigger: the newest
// INBOX messages after connecting, the messages that just arrived, and the
// threads on the page the list is showing. Only the body text is fetched;
// attachments wait until they are opened. 0 turns prefetching off.
export const PREFETCH_LIMIT = Math.max(
  0,
  Number(process.env.BUN_MAIL_PREFETCH ?? 30) || 0,
);

// How often a folder's flags (read, starred, answered) and expunged messages
// are reconciled with the server. Header sync only learns the flags of what it
// fetches, so without this mail read on another device stays unread here.
// Servers with CONDSTORE answer with just what changed, so they can be asked
// more often; the full scan the others need is throttled further in
// `reconcile.ts`.
export const FLAG_RECONCILE_INTERVAL_MS = Math.max(
  0,
  Number(process.env.BUN_MAIL_FLAG_RECONCILE_MS ?? 5 * 60_000) || 0,
);

function resolveWebDist(): string {
  const candidates = [
    join(import.meta.dir, "..", "web", "dist"),
    join(process.cwd(), "web", "dist"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

export const WEB_DIST = resolveWebDist();

// ------------------------------------------------------------------ updates
//
// The Tauri shell tells the sidecar which version and which .app bundle it is
// running as, because the sidecar is compiled separately from the app.
export const RUNTIME_APP_VERSION =
  (process.env.BUN_MAIL_APP_VERSION ?? "").trim() || APP_VERSION;
export const APP_BUNDLE_PATH = (process.env.BUN_MAIL_APP_BUNDLE ?? "").trim() || null;

// `latest.json` published as a GitHub Release asset. The `releases/latest/download`
// redirect has no API rate limit and needs no credentials for public repos.
export const UPDATE_FEED_URL =
  (process.env.BUN_MAIL_UPDATE_FEED ?? "").trim() ||
  "https://github.com/derekLee999/bun-mail/releases/latest/download/latest.json";
export const UPDATE_DOWNLOAD_DIR = join(DATA_DIR, "updates");
export const UPDATE_AUTO_CHECK = process.env.BUN_MAIL_UPDATE_AUTO !== "0";
export const UPDATE_CHECK_INTERVAL_MS = Number(
  process.env.BUN_MAIL_UPDATE_INTERVAL_MS ?? 6 * 60 * 60_000,
);
export const UPDATE_STARTUP_DELAY_MS = Number(
  process.env.BUN_MAIL_UPDATE_STARTUP_DELAY_MS ?? 5_000,
);
export const UPDATE_VERIFY_DOWNLOAD = process.env.BUN_MAIL_UPDATE_VERIFY !== "0";
