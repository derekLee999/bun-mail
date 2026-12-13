import { NO_SUBJECT_SENTINEL } from "../shared/types.ts";
import type { Participant } from "../shared/types.ts";

export function log(scope: string, ...args: unknown[]) {
  const time = new Date().toISOString().slice(11, 19);
  console.log(`[${time}] ${scope}`, ...args);
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function toIso(value: Date | string | number | null | undefined): string {
  if (value == null) return new Date(0).toISOString();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return new Date(0).toISOString();
  return date.toISOString();
}

export function parseAddressList(input: unknown): Participant[] {
  if (!input) return [];
  const list = Array.isArray(input) ? input : [input];
  const out: Participant[] = [];
  for (const item of list) {
    if (!item) continue;
    if (typeof item === "string") {
      // A raw header value holds every address, not just the first one.
      for (const entry of splitAddressHeader(item)) {
        const parsed = parseAddressEntry(entry);
        if (parsed) out.push(parsed);
      }
      continue;
    }
    const obj = item as { name?: string; address?: string };
    const address = extractAddress(obj.address);
    if (address) out.push({ name: obj.name || undefined, address });
  }
  return dedupeParticipants(out);
}

/** Splits a raw address header on the commas that separate its addresses. */
function splitAddressHeader(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  let inAngle = false;
  for (const char of value) {
    if (char === '"') inQuotes = !inQuotes;
    else if (char === "<" && !inQuotes) inAngle = true;
    else if (char === ">" && !inQuotes) inAngle = false;
    else if (char === "," && !inQuotes && !inAngle) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** One `Name <address>` or bare `address` entry of an address header. */
function parseAddressEntry(entry: string): Participant | null {
  const angle = entry.match(/^(.*?)<([^<>]+)>\s*$/);
  const address = extractAddress(angle ? angle[2] : entry);
  if (!address) return null;
  const name = angle ? decodeEncodedWords(angle[1].trim().replace(/^"|"$/g, "").trim()) : "";
  return { name: name || undefined, address };
}

/**
 * Decodes RFC 2047 encoded words (`=?UTF-8?B?...?=`) in a header value. The
 * IMAP envelope arrives already decoded, but a header read straight from the
 * server (`BODY.PEEK[HEADER.FIELDS ...]`) does not.
 */
export function decodeEncodedWords(value: string): string {
  if (!value.includes("=?")) return value;
  return value.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (match, charset: string, kind: string, text: string) => {
    try {
      let bytes: Buffer;
      if (kind.toUpperCase() === "B") {
        bytes = Buffer.from(text, "base64");
      } else {
        const out: number[] = [];
        for (let index = 0; index < text.length; index += 1) {
          const char = text[index]!;
          const hex = text.slice(index + 1, index + 3);
          if (char === "_") out.push(0x20);
          else if (char === "=" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
            out.push(Number.parseInt(hex, 16));
            index += 2;
          } else out.push(char.charCodeAt(0) & 0xff);
        }
        bytes = Buffer.from(out);
      }
      return new TextDecoder(charset.toLowerCase()).decode(bytes);
    } catch {
      // An unknown charset or a malformed word: keep what the header said.
      return match;
    }
  });
}

export function extractAddress(value: string | undefined | null): string {
  if (!value) return "";
  const trimmed = value.trim();
  const angle = trimmed.match(/<([^>]+)>/);
  const candidate = (angle ? angle[1] : trimmed).trim().toLowerCase();
  return candidate.includes("@") ? candidate : "";
}

export function dedupeParticipants(list: Participant[]): Participant[] {
  const seen = new Set<string>();
  const out: Participant[] = [];
  for (const item of list) {
    const key = item.address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The file name an exported message gets: `2026-12-13 1031 subject.eml`.
 * Characters macOS will not put in a file name are replaced, and the subject
 * is kept short so the name stays readable in Finder.
 */
export function emlFilename(subject: string, date: string | null, uid: number): string {
  const when = date ? new Date(date) : null;
  const stamp =
    when && Number.isFinite(when.getTime())
      ? `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}-${String(
          when.getDate(),
        ).padStart(2, "0")} ${String(when.getHours()).padStart(2, "0")}${String(
          when.getMinutes(),
        ).padStart(2, "0")}`
      : String(uid);
  const title = (subject === NO_SUBJECT_SENTINEL ? "" : subject)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 80)
    .trim();
  return `${stamp} ${title || "mail"}`.trim() + ".eml";
}

/** `a.eml`, `a (2).eml`, … so one export never overwrites another. */
export function uniqueFileName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) {
    taken.add(name);
    return name;
  }
  const stem = name.toLowerCase().endsWith(".eml") ? name.slice(0, -4) : name;
  for (let index = 2; ; index += 1) {
    const candidate = `${stem} (${index}).eml`;
    if (!taken.has(candidate)) {
      taken.add(candidate);
      return candidate;
    }
  }
}

export function makeSnippet(text: string | null | undefined, html?: string | null): string {
  const source = text?.trim() || (html ? stripHtml(html) : "");
  return source.slice(0, 240);
}

export function parseReferences(
  references: string | string[] | undefined,
  inReplyTo?: string,
  messageId?: string,
): string[] {
  const refs: string[] = [];
  const push = (value: string | undefined) => {
    if (!value) return;
    const matches = value.match(/<[^>]+>/g);
    if (matches) refs.push(...matches.map((m) => m.trim()));
    else if (value.trim()) refs.push(value.trim());
  };
  if (Array.isArray(references)) {
    for (const ref of references) push(ref);
  } else {
    push(references);
  }
  push(inReplyTo);
  push(messageId);
  return [...new Set(refs)];
}

export function normalizeSubject(subject: string): string {
  return subject
    .replace(/^((re|fwd?|fw)\s*:\s*)+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function safeFilename(name: string, fallback = "attachment"): string {
  const cleaned = name
    .replace(/[/\\?%*:|"<>]/g, "_")
    .replace(/\.\.+/g, ".")
    .trim();
  return cleaned.slice(0, 180) || fallback;
}

export function avatarColor(seed: string): string {
  const palette = [
    "#e5484d",
    "#e54d2e",
    "#f76b15",
    "#d4a72c",
    "#30a46c",
    "#12a594",
    "#0091ff",
    "#3e63dd",
    "#6e56cf",
    "#ab4aba",
  ];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return palette[hash % palette.length];
}

/** Rejects with `error` when `promise` has not settled within `ms`. */
export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  error: Error,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(error), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}