// Small browser-side helpers shared by the composer and the reply flow.

export interface Recipient {
  address: string;
}

const EMAIL_PATTERN =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export function isValidEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_PATTERN.test(value);
}

/**
 * Parse what the user typed into the recipient input. Splits on commas,
 * semicolons and newlines, strips an optional `Name <address>` wrapper and
 * reports invalid tokens so the UI can keep them visible.
 */
export function parseAddressInput(raw: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const token of raw.split(/[,;\n\r]+/)) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const angle = trimmed.match(/<([^<>]+)>/);
    const address = (angle ? angle[1] : trimmed).trim().toLowerCase();
    if (!isValidEmail(address)) {
      invalid.push(trimmed);
      continue;
    }
    if (seen.has(address)) continue;
    seen.add(address);
    valid.push(address);
  }
  return { valid, invalid };
}

export function recipientsFrom(input: string | string[] | undefined | null): Recipient[] {
  if (!input) return [];
  const source = Array.isArray(input) ? input.join(",") : input;
  return parseAddressInput(source).valid.map((address) => ({ address }));
}

export function uniqueRecipients(people: Recipient[]): Recipient[] {
  const seen = new Set<string>();
  const out: Recipient[] = [];
  for (const person of people) {
    const address = person.address.toLowerCase();
    if (!address || seen.has(address)) continue;
    seen.add(address);
    out.push({ address });
  }
  return out;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Convert a plain-text seed (reply quote, pasted text) into editor HTML. */
export function textToHtml(text: string): string {
  if (!text) return "";
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((paragraph) => {
      const lines = paragraph.split("\n").map((line) => escapeHtml(line)).join("<br>");
      return `<p>${lines || "<br>"}</p>`;
    })
    .join("");
}

export function htmlIsEmpty(html: string): boolean {
  if (!html.trim()) return true;
  const host = document.createElement("div");
  host.innerHTML = html;
  if (host.querySelector("img, video, audio, hr, table")) return false;
  return !(host.textContent ?? "").replace(/\u00a0/g, " ").trim();
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return "0 B";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

export async function fileToBase64(file: File): Promise<string> {
  const dataUrl = await readFileAsDataUrl(file);
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : "";
}

export function normalizeLink(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (/^(https?:|mailto:|tel:)/i.test(value)) {
    try {
      const url = new URL(value);
      if (/^(javascript|data|vbscript):/i.test(url.protocol)) return null;
      return value;
    } catch {
      return null;
    }
  }
  if (/^www\./i.test(value)) return `https://${value}`;
  if (/^[^\s/@]+\.[^\s/]+/.test(value)) return `https://${value}`;
  return null;
}