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