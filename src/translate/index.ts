import { createHash } from "node:crypto";
import type {
  TranslateFormat,
  TranslateTarget,
} from "../../shared/translate.ts";
import { getDb } from "../db/index.ts";
import { errorMessage, log } from "../util.ts";
import {
  AiRequestError,
  getVerifiedAi,
  markAiUnverified,
  translateWithAi,
} from "./ai.ts";
import { googleTranslateEndpoint, translateGoogle } from "./google.ts";

// The SQLite cache is the durable layer; this in-memory map only removes the
// hot round-trips. Segments are usually short, so a smaller map bounds memory
// without changing behaviour, and long values stay in SQLite only.
const MEMORY_LIMIT = 400;
const MEMORY_VALUE_LIMIT = 8 * 1024;
const SQLITE_LIMIT = 5_000;
const CLEAN_EVERY = 200;

export type TranslationProvider = "ai" | "google";

export interface TranslateOutcome {
  translations: string[];
  provider: TranslationProvider;
}

const memory = new Map<string, string>();
let writesSinceClean = 0;

function memoryGet(key: string): string | undefined {
  const value = memory.get(key);
  if (value === undefined) return undefined;
  // Refresh insertion order so the oldest key is evicted first.
  memory.delete(key);
  memory.set(key, value);
  return value;
}

function memorySet(key: string, value: string): void {
  if (value.length > MEMORY_VALUE_LIMIT) return;
  if (memory.size >= MEMORY_LIMIT) {
    const oldest = memory.keys().next().value;
    if (oldest !== undefined) memory.delete(oldest);
  }
  memory.set(key, value);
}

const CACHE_VERSION = "2";

/**
 * `source` names what produced the translation: Google's endpoint, or the
 * provider and model that answered. Two providers never share an entry.
 */
function cacheKey(
  target: TranslateTarget,
  format: TranslateFormat,
  provider: TranslationProvider,
  source: string,
  text: string,
): string {
  return createHash("sha256")
    .update(CACHE_VERSION)
    .update("\0")
    .update(provider)
    .update("\0")
    .update(source)
    .update("\0")
    .update(target)
    .update("\0")
    .update(format)
    .update("\0")
    .update(text)
    .digest("hex");
}

function sqliteGet(key: string): string | null {
  const row = getDb()
    .query("SELECT translated FROM translation_cache WHERE key = ?")
    .get(key) as { translated: string } | null;
  return row?.translated ?? null;
}

function sqlitePut(
  key: string,
  target: TranslateTarget,
  format: TranslateFormat,
  translated: string,
): void {
  const db = getDb();
  db.query(
    "INSERT OR REPLACE INTO translation_cache (key, target, format, translated, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(key, target, format, translated, new Date().toISOString());

  writesSinceClean += 1;
  if (writesSinceClean < CLEAN_EVERY) return;
  writesSinceClean = 0;
  db.exec(
    `DELETE FROM translation_cache WHERE rowid NOT IN (
       SELECT rowid FROM translation_cache ORDER BY rowid DESC LIMIT ${SQLITE_LIMIT}
     )`,
  );
}

const HAS_LETTER = /\p{L}/u;

/**
 * Translate a list of segments in order, reusing the persistent cache.
 *
 * A verified AI model is preferred. If it is not configured, or the request
 * fails, the Google web endpoint is used instead. The two providers have
 * separate cache namespaces, so enabling AI later does not silently reuse
 * Google translations.
 */
export async function translateSegments(
  segments: readonly string[],
  target: TranslateTarget,
  format: TranslateFormat,
): Promise<TranslateOutcome> {
  const ai = await getVerifiedAi();
  const cacheProvider: TranslationProvider = ai ? "ai" : "google";
  const aiSource = ai ? `${ai.provider}:${ai.config.model}` : "ai";
  const results = new Array<string>(segments.length);
  const missing = new Map<
    string,
    { text: string; indexes: number[]; googleKey: string }
  >();

  for (let index = 0; index < segments.length; index += 1) {
    const text = segments[index] ?? "";
    if (!text.trim() || !HAS_LETTER.test(text)) {
      results[index] = text;
      continue;
    }

    const key = cacheKey(target, format, cacheProvider, aiSource, text);
    const cached = memoryGet(key) ?? sqliteGet(key);
    if (cached !== null) {
      memorySet(key, cached);
      results[index] = cached;
      continue;
    }

    const pending = missing.get(key);
    if (pending) pending.indexes.push(index);
    else {
      missing.set(key, {
        text,
        indexes: [index],
        googleKey: cacheKey(target, format, "google", googleTranslateEndpoint, text),
      });
    }
  }

  if (missing.size === 0) {
    return { translations: results, provider: cacheProvider };
  }

  const entries = [...missing.entries()];
  const texts = entries.map(([, entry]) => entry.text);
  let provider: TranslationProvider = "google";
  let translated: string[];

  if (ai) {
    try {
      translated = await translateWithAi(
        ai.config,
        ai.apiKey,
        texts,
        target,
        format,
      );
      provider = "ai";
    } catch (error) {
      if (
        error instanceof AiRequestError &&
        (error.upstreamStatus === 401 ||
          error.upstreamStatus === 403 ||
          error.upstreamStatus === 404)
      ) {
        await markAiUnverified();
      }
      log("translate", `AI failed, using Google: ${errorMessage(error)}`);
      translated = await translateGoogle(texts, target, format);
    }
  } else {
    translated = await translateGoogle(texts, target, format);
  }

  entries.forEach(([key, entry], index) => {
    const value = translated[index] ?? entry.text;
    const cacheKeyForProvider = provider === "ai" ? key : entry.googleKey;
    memorySet(cacheKeyForProvider, value);
    sqlitePut(cacheKeyForProvider, target, format, value);
    for (const targetIndex of entry.indexes) results[targetIndex] = value;
  });

  return { translations: results, provider };
}

/** Clear both the memory cache and the SQLite translation cache. */
export function clearTranslationCache(): void {
  memory.clear();
  getDb().exec("DELETE FROM translation_cache");
}

/** Used by tests; does not touch SQLite. */
export function clearTranslationMemory(): void {
  memory.clear();
}
