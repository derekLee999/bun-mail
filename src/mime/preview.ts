import { stripHtml } from "../util.ts";

function decodeQuotedPrintable(input: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (char === "=") {
      if (input[i + 1] === "\r" && input[i + 2] === "\n") {
        i += 2;
        continue;
      }
      if (input[i + 1] === "\n") {
        i += 1;
        continue;
      }
      const hex = input.slice(i + 1, i + 3);
      if (/^[0-9a-f]{2}$/i.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    bytes.push(char.charCodeAt(0));
  }
  return Buffer.from(bytes).toString("utf8");
}

function decodeBase64Prefix(input: string): string {
  const cleaned = input.replace(/[^A-Za-z0-9+/=]/g, "");
  const usable = cleaned.slice(0, cleaned.length - (cleaned.length % 4));
  if (!usable) return "";
  try {
    return Buffer.from(usable, "base64").toString("utf8");
  } catch {
    return "";
  }
}

function headerValue(headers: string, name: string): string {
  const match = new RegExp(`^${name}:\\s*(.+)$`, "im").exec(headers);
  return match?.[1]?.split(";")[0]?.trim() ?? "";
}

/**
 * Turn a partial IMAP body fetch (usually BODY[1]<0.1200>) into a list
 * preview. The chunk may contain MIME headers, a boundary, or an encoded
 * text part, so this is deliberately forgiving.
 */
export function extractPreview(raw: Uint8Array | ArrayBuffer): string {
  let text = Buffer.from(raw as Uint8Array).toString("utf8");
  if (!text.trim()) return "";

  const separator = text.search(/\r?\n\r?\n/);
  if (separator >= 0) {
    const headers = text.slice(0, separator);
    let body = text.slice(separator).replace(/^\r?\n\r?\n/, "");
    const encoding = headerValue(headers, "content-transfer-encoding").toLowerCase();
    const contentType = headerValue(headers, "content-type").toLowerCase();

    if (encoding === "quoted-printable") body = decodeQuotedPrintable(body);
    else if (encoding === "base64") body = decodeBase64Prefix(body);

    text = contentType.includes("text/html") ? stripHtml(body) : body;
  }

  text = text
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      if (trimmed.startsWith("--")) return false;
      return !/^(content-type|content-transfer-encoding|content-disposition|content-id|mime-version):/i.test(
        trimmed,
      );
    })
    .join("\n");

  text = stripHtml(text)
    .replace(/=\r?\n/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();

  // If the chunk was an undecodable base64 blob or binary data, don't show
  // gibberish.
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) return "";
  if (/^[A-Za-z0-9+/=]{40,}$/.test(text)) return "";
  return text.slice(0, 180);
}
