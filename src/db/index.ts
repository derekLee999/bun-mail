import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DB_PATH } from "../config.ts";
import { log } from "../util.ts";
import { SCHEMA_SQL } from "./schema.ts";

let db: Database | null = null;

export function initDb(path: string = DB_PATH): Database {
  if (db) return db;
  mkdirSync(dirname(path), { recursive: true });
  db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA_SQL);
  // Lightweight forward migration for databases created before the column
  // existed. CREATE TABLE IF NOT EXISTS does not alter existing tables.
  const accountColumns = db.query("PRAGMA table_info(account)").all() as Array<{
    name: string;
  }>;
  if (!accountColumns.some((column) => column.name === "avatar")) {
    db.exec("ALTER TABLE account ADD COLUMN avatar TEXT NOT NULL DEFAULT ''");
  }
  if (!accountColumns.some((column) => column.name === "sender_name")) {
    // Accounts created before sender names existed fall back to their
    // display name at send time, so the empty default is intentional.
    db.exec("ALTER TABLE account ADD COLUMN sender_name TEXT NOT NULL DEFAULT ''");
  }
  if (!accountColumns.some((column) => column.name === "servers_json")) {
    // Only custom IMAP accounts store endpoints here; presets stay implicit.
    db.exec(
      "ALTER TABLE account ADD COLUMN servers_json TEXT NOT NULL DEFAULT '{}'",
    );
  }

  const stateColumns = db.query("PRAGMA table_info(mailbox_state)").all() as Array<{
    name: string;
  }>;
  if (!stateColumns.some((column) => column.name === "window_start")) {
    // Folders synced before this column existed keep 0 ("not known"), which
    // makes the reconciliation treat everything below the oldest stored
    // message as the part of the folder that was never synced.
    db.exec("ALTER TABLE mailbox_state ADD COLUMN window_start INTEGER NOT NULL DEFAULT 0");
  }

  const messageColumns = db.query("PRAGMA table_info(message)").all() as Array<{
    name: string;
  }>;
  if (!messageColumns.some((column) => column.name === "show_images")) {
    db.exec("ALTER TABLE message ADD COLUMN show_images INTEGER NOT NULL DEFAULT 0");
  }
  if (!messageColumns.some((column) => column.name === "structure_json")) {
    // Messages already stored keep their bodies; they just cannot be
    // prefetched part by part until their next header fetch.
    db.exec("ALTER TABLE message ADD COLUMN structure_json TEXT");
  }
  if (!messageColumns.some((column) => column.name === "reply_to_json")) {
    // "Reply" must answer the Reply-To header when there is one; mail stored
    // before this column existed simply has none until its next header fetch.
    db.exec("ALTER TABLE message ADD COLUMN reply_to_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!messageColumns.some((column) => column.name === "is_answered")) {
    db.exec("ALTER TABLE message ADD COLUMN is_answered INTEGER NOT NULL DEFAULT 0");
  }
  if (!messageColumns.some((column) => column.name === "otp_code")) {
    // Mail stored before this column existed simply has no code until the
    // next index pass; nothing is lost by starting empty.
    db.exec("ALTER TABLE message ADD COLUMN otp_code TEXT");
    db.exec("ALTER TABLE message ADD COLUMN otp_confidence INTEGER NOT NULL DEFAULT 0");
    db.exec("ALTER TABLE message ADD COLUMN otp_fingerprint TEXT");
  }
  if (!messageColumns.some((column) => column.name === "otp_source")) {
    // Existing codes have no source yet. The first rules refresh works it out
    // from the old rules and then keeps the marker for every later pass.
    db.exec("ALTER TABLE message ADD COLUMN otp_source TEXT");
  }
  if (!messageColumns.some((column) => column.name === "reply_to_checked")) {
    // Mail stored before Reply-To was kept has to be asked for once; this
    // remembers that the server has already answered, even when it had none.
    db.exec("ALTER TABLE message ADD COLUMN reply_to_checked INTEGER NOT NULL DEFAULT 0");
  }

  // The composer grew from a plain-text v1 draft into a rich draft with
  // Cc/Bcc, attachments and reply headers. Keep existing local drafts by
  // adding the new columns in place.
  const draftColumns = db.query("PRAGMA table_info(draft)").all() as Array<{
    name: string;
  }>;
  const draftMigrations: Array<[string, string]> = [
    ["bcc_json", "ALTER TABLE draft ADD COLUMN bcc_json TEXT NOT NULL DEFAULT '[]'"],
    ["html", "ALTER TABLE draft ADD COLUMN html TEXT NOT NULL DEFAULT ''"],
    [
      "attachments_json",
      "ALTER TABLE draft ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]'",
    ],
    ["in_reply_to", "ALTER TABLE draft ADD COLUMN in_reply_to TEXT"],
    [
      "references_json",
      "ALTER TABLE draft ADD COLUMN references_json TEXT NOT NULL DEFAULT '[]'",
    ],
    ["message_id", "ALTER TABLE draft ADD COLUMN message_id TEXT"],
    ["server_message_id", "ALTER TABLE draft ADD COLUMN server_message_id INTEGER"],
  ];
  for (const [name, sql] of draftMigrations) {
    if (!draftColumns.some((column) => column.name === name)) db.exec(sql);
  }
  log("db", `opened ${path}`);
  return db;
}

export function getDb(): Database {
  if (!db) throw new Error("database not initialised");
  return db;
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}
