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
  const messageColumns = db.query("PRAGMA table_info(message)").all() as Array<{
    name: string;
  }>;
  if (!messageColumns.some((column) => column.name === "show_images")) {
    db.exec("ALTER TABLE message ADD COLUMN show_images INTEGER NOT NULL DEFAULT 0");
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