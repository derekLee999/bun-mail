import type { TranslateTarget } from "@shared/translate";
import {
  translateHtml,
  translatePlainText,
  type TranslateHtmlOptions,
  type TranslateHtmlResult,
  type TranslateTextOptions,
  type TranslateTextResult,
} from "./html.ts";
import { requestSegments } from "./transport.ts";

const HTML_CACHE_LIMIT = 20;
const TEXT_CACHE_LIMIT = 200;
// Entry caps are not enough on their own: translated HTML can be large, so the
// caches also hold a byte budget and evict the oldest entries past it.
const HTML_CACHE_BYTES = 8 * 1024 * 1024;
const TEXT_CACHE_BYTES = 1 * 1024 * 1024;

const htmlCache = new Map<string, string>();
const textCache = new Map<string, string>();

/** Small, fast non-cryptographic digest for in-memory cache keys. */
function hash(text: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9 ^ text.length;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x85ebca6b);
  }
  return `${(first >>> 0).toString(36)}-${(second >>> 0).toString(36)}-${text.length.toString(36)}`;
}

/** Stores an entry and evicts the oldest ones past the entry/byte limits. */
function remember(
  cache: Map<string, string>,
  key: string,
  value: string,
  limit: number,
  budget: number,
): void {
  const existing = cache.get(key);
  if (existing !== undefined) cache.delete(key);
  cache.set(key, value);

  let bytes = 0;
  for (const entry of cache.values()) bytes += entry.length;
  while ((cache.size > limit || bytes > budget) && cache.size > 0) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    const removed = cache.get(oldest) ?? "";
    cache.delete(oldest);
    bytes -= removed.length;
  }
}

export function cachedTranslatedHtml(html: string, target: TranslateTarget): string | null {
  return htmlCache.get(`${target}\0${hash(html)}`) ?? null;
}

export async function translateHtmlCached(
  html: string,
  target: TranslateTarget,
  options?: TranslateHtmlOptions,
): Promise<TranslateHtmlResult> {
  const key = `${target}\0${hash(html)}`;
  const cached = htmlCache.get(key);
  if (cached !== undefined) return { html: cached, failed: false, translated: 1 };

  const result = await translateHtml(html, target, options);
  if (!result.failed && result.translated > 0) {
    remember(htmlCache, key, result.html, HTML_CACHE_LIMIT, HTML_CACHE_BYTES);
  }
  return result;
}

export async function translateTextCached(
  text: string,
  target: TranslateTarget,
): Promise<string> {
  if (!text.trim()) return text;
  const key = `${target}\0${text}`;
  const cached = textCache.get(key);
  if (cached !== undefined) return cached;

  const [translated] = await requestSegments([text], target, "text");
  const value = translated ?? text;
  remember(textCache, key, value, TEXT_CACHE_LIMIT, TEXT_CACHE_BYTES);
  return value;
}

export async function translatePlainTextCached(
  text: string,
  target: TranslateTarget,
  options?: TranslateTextOptions,
): Promise<TranslateTextResult> {
  const key = `plain\0${target}\0${hash(text)}`;
  const cached = htmlCache.get(key);
  if (cached !== undefined) return { text: cached, failed: false };

  const result = await translatePlainText(text, target, options);
  if (!result.failed) {
    remember(htmlCache, key, result.text, HTML_CACHE_LIMIT, HTML_CACHE_BYTES);
  }
  return result;
}

/** Clearing is mostly useful for a language change in a long-lived session. */
export function clearClientTranslationCache(): void {
  htmlCache.clear();
  textCache.clear();
}