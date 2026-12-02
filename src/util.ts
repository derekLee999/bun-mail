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
      const address = extractAddress(item);
      if (address) out.push({ address });
      continue;
    }
    const obj = item as { name?: string; address?: string };
    const address = extractAddress(obj.address);
    if (address) out.push({ name: obj.name || undefined, address });
  }
  return dedupeParticipants(out);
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

export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}