// RFC 5322 / MIME message builder for outgoing mail.
//
// Bun Mail intentionally keeps this small and dependency-free: the composer
// only needs UTF-8 text/html, regular attachments and inline data-URL images,
// and a predictable multipart tree that Gmail, QQ Mail and 163 all accept.

import { APP_VERSION } from "../config.ts";
import type { OutgoingAttachment } from "../../shared/types.ts";
import { AppError } from "../errors.ts";
import { t } from "../i18n.ts";
import { safeFilename } from "../util.ts";

export interface MailboxAddress {
  name?: string;
  address: string;
}

export interface BuildMessageInput {
  from: MailboxAddress;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  html?: string;
  text?: string;
  attachments?: OutgoingAttachment[];
  inReplyTo?: string | null;
  references?: string[];
  messageId?: string;
  date?: Date;
  /**
   * Builds a draft copy stored in the Drafts folder: recipients are optional
   * and the Bcc header is kept so reopening the draft restores blind copies.
   */
  draft?: boolean;
}

export interface BuiltMessage {
  raw: string;
  messageId: string;
  messageSize: number;
  subject: string;
  envelope: string[];
}

export interface InlineImage {
  cid: string;
  filename: string;
  mimeType: string;
  data: Uint8Array;
}

const MAX_HEADER_LINE = 78;
const MAX_SUBJECT_BYTES = 48 * 1024;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** The same caps in MB, as the messages state them. */
const MAX_ATTACHMENT_MB = MAX_ATTACHMENT_BYTES / 1024 / 1024;
const MAX_TOTAL_ATTACHMENT_MB = MAX_TOTAL_ATTACHMENT_BYTES / 1024 / 1024;

// A deliberately conservative ASCII mailbox check. The supported providers
// all use ASCII addresses; rejecting exotic forms here keeps SMTPUTF8 and
// header-injection edge cases out of the sender.
const EMAIL_PATTERN =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export function isValidAddress(value: string): boolean {
  return value.length <= 254 && EMAIL_PATTERN.test(value);
}

/**
 * Accepts a comma/semicolon/newline separated recipient list. Display names
 * are dropped on purpose: the stored To header uses bare addresses so users
 * cannot accidentally inject header syntax through a pasted label.
 */
export function parseRecipientList(input: string | string[] | null | undefined): {
  valid: string[];
  invalid: string[];
} {
  const raw = Array.isArray(input) ? input.join(",") : (input ?? "");
  const tokens = raw
    .split(/[,;\n\r]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const angle = token.match(/<([^<>]+)>/);
    const address = (angle ? angle[1] : token).trim().toLowerCase();
    if (!isValidAddress(address)) {
      invalid.push(token);
      continue;
    }
    if (seen.has(address)) continue;
    seen.add(address);
    valid.push(address);
  }
  return { valid, invalid };
}

function cleanHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Fold a whitespace-separated header at spaces so the line stays under 78. */
function foldHeader(name: string, value: string): string {
  const words = value.split(/\s+/).filter(Boolean);
  if (!words.length) return `${name}:`;
  let line = `${name}: ${words[0]}`;
  const lines: string[] = [];
  for (const word of words.slice(1)) {
    if (line.length + 1 + word.length <= MAX_HEADER_LINE) {
      line += ` ${word}`;
    } else {
      lines.push(line);
      line = ` ${word}`;
    }
  }
  lines.push(line);
  return lines.join("\r\n");
}

function encodeBase64(data: string | Uint8Array): string {
  return typeof data === "string"
    ? Buffer.from(data, "utf8").toString("base64")
    : Buffer.from(data).toString("base64");
}

function wrapBase64(value: string): string {
  return value.replace(/.{1,76}/g, "$&\r\n").trimEnd();
}

function splitEncodedWords(text: string): string[] {
  const bytes = Buffer.from(text, "utf8");
  const chunks: string[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(bytes.length, start + 42);
    // Never split a UTF-8 code point: continuation bytes are 10xxxxxx.
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end -= 1;
    if (end <= start) end = Math.min(bytes.length, start + 42);
    // Continue to the next code-point start so the chunk contains complete
    // UTF-8 sequences (base64 of a partial sequence would decode to garbage).
    let next = end;
    while (next < bytes.length && (bytes[next] & 0xc0) === 0x80) next += 1;
    const piece = bytes.subarray(start, next);
    chunks.push(`=?UTF-8?B?${piece.toString("base64")}?=`);
    start = next;
  }
  return chunks.length ? chunks : ["=?UTF-8?B??="];
}

/**
 * Encode a header value as RFC 2047 encoded words when it contains non-ASCII
 * text. ASCII values are left readable and folded only at whitespace.
 */
export function encodeHeaderValue(value: string): string {
  const clean = cleanHeaderValue(value).slice(0, MAX_SUBJECT_BYTES);
  if (!/[^\x20-\x7e]/.test(clean)) {
    if (clean.length <= MAX_HEADER_LINE) return clean;
    const words = clean.split(" ");
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      if (!line) line = word;
      else if (line.length + 1 + word.length <= MAX_HEADER_LINE) line += ` ${word}`;
      else {
        lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
    return lines.join("\r\n ");
  }
  return splitEncodedWords(clean).join("\r\n ");
}

function quoteDisplayName(name: string): string {
  if (!/[^\x20-\x7e]/.test(name)) {
    if (/[()<>[\]:;@\\,."]/.test(name) || /^\s|\s$/.test(name)) {
      return `"${name.replace(/(["\\])/g, "\\$1")}"`;
    }
    return name;
  }
  return encodeHeaderValue(name);
}

export function formatMailbox(mailbox: MailboxAddress): string {
  const name = mailbox.name ? cleanHeaderValue(mailbox.name) : "";
  if (!name) return mailbox.address;
  return `${quoteDisplayName(name)} <${mailbox.address}>`;
}

function encodeFilenameParam(filename: string): string {
  return encodeURIComponent(filename)
    .replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "%20");
}

function asciiFilenameFallback(filename: string): string {
  const fallback = filename
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\]/g, "_")
    .trim();
  return fallback || "attachment";
}

/**
 * The `filename=` parameter is not an RFC 2047 field, but every mainstream
 * client (including PostalMime, used by our own parser) understands an
 * encoded word there. It gives Chinese filenames a readable fallback next to
 * the standards-compliant `filename*=UTF-8''...` parameter.
 */
function parameterFilename(filename: string): string {
  if (!/[^\x20-\x7e]/.test(filename)) return asciiFilenameFallback(filename);
  return `=?UTF-8?B?${Buffer.from(filename, "utf8").toString("base64")}?=`;
}

function guardAttachment(attachment: OutgoingAttachment): {
  data: Uint8Array;
  filename: string;
  mimeType: string;
} {
  const name = attachment.filename || "";
  const base64 = attachment.dataBase64.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
    throw new AppError("attachment.data_invalid", { name });
  }
  const data = Buffer.from(base64, "base64");
  if (!data.byteLength) throw new AppError("attachment.file_empty", { name });
  if (data.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new AppError("attachment.too_large", { name, max: MAX_ATTACHMENT_MB });
  }
  const mimeType = (attachment.mimeType || "application/octet-stream")
    .split(";")[0]
    .replace(/[\r\n]/g, "")
    .trim()
    .toLowerCase();
  if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mimeType)) {
    throw new AppError("attachment.type_invalid", { name });
  }
  return {
    data,
    filename: safeFilename(cleanHeaderValue(attachment.filename || "attachment")),
    mimeType,
  };
}

function decodeEntities(value: string): string {
  return value.replace(
    /&(#x?[0-9a-f]+|amp|apos|gt|hellip|ldquo|lsquo|lt|mdash|nbsp|ndash|quot|rdquo|rsquo);/gi,
    (match, entity: string) => {
      const lower = entity.toLowerCase();
      if (lower.startsWith("#x")) {
        const code = Number.parseInt(lower.slice(2), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      if (lower.startsWith("#")) {
        const code = Number.parseInt(lower.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      const map: Record<string, string> = {
        amp: "&",
        apos: "'",
        gt: ">",
        hellip: "…",
        ldquo: "“",
        lsquo: "‘",
        lt: "<",
        mdash: "—",
        nbsp: " ",
        ndash: "–",
        quot: '"',
        rdquo: "”",
        rsquo: "’",
      };
      return map[lower] ?? match;
    },
  );
}

/** A readable text/plain fallback for rich-text messages. */
export function htmlToText(html: string): string {
  const withBreaks = html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<head[\s\S]*?<\/head>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|header|footer|h[1-6]|tr|blockquote|pre)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<\/li>/gi, "")
    .replace(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi, (_, src: string) =>
      /^cid:/i.test(src) ? t("server.mail.inlineImage") : "",
    )
    .replace(/<[^>]+>/g, "");
  return decodeEntities(withBreaks)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

interface ExtractedHtml {
  html: string;
  inline: InlineImage[];
}

/**
 * Pull data-URL images out of the composed HTML and replace them with CID
 * references. This is what makes pasted screenshots and the "insert image"
 * button work in real mail clients without hosting the images anywhere.
 */
export function extractInlineImages(html: string): ExtractedHtml {
  const inline: InlineImage[] = [];
  let total = 0;
  const pattern =
    /(<img\b[^>]*?\bsrc\s*=\s*)(["'])data:(image\/[a-z0-9.+-]+);base64,([^"']+)\2/gi;
  const nextHtml = html.replace(
    pattern,
    (match, prefix: string, quote: string, mimeType: string, data: string) => {
      const bytes = Buffer.from(data.replace(/\s+/g, ""), "base64");
      if (!bytes.byteLength) return match;
      total += bytes.byteLength;
      if (total > MAX_TOTAL_ATTACHMENT_BYTES) {
        throw new AppError("attachment.inline_images_too_large", {
          max: MAX_TOTAL_ATTACHMENT_MB,
        });
      }
      const cid = `${crypto.randomUUID()}@bunmail`;
      const extension = mimeType.split("/")[1]?.replace(/[^a-z0-9]/g, "") || "png";
      inline.push({
        cid,
        filename: `image-${inline.length + 1}.${extension}`,
        mimeType: mimeType.toLowerCase(),
        data: bytes,
      });
      return `${prefix}${quote}cid:${cid}${quote}`;
    },
  );
  return { html: nextHtml, inline };
}

function textPart(text: string): string {
  return [
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(encodeBase64(text)),
  ].join("\r\n");
}

function htmlPart(html: string): string {
  const document = [
    "<!DOCTYPE html>",
    '<html><head><meta charset="UTF-8"></head><body>',
    html,
    "</body></html>",
  ].join("\r\n");
  return [
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(encodeBase64(document)),
  ].join("\r\n");
}

function attachmentPart(
  data: Uint8Array,
  filename: string,
  mimeType: string,
  disposition: "attachment" | "inline",
  cid?: string,
): string {
  const fallback = parameterFilename(filename);
  const headers = [
    `Content-Type: ${mimeType}; name="${fallback}"`,
    "Content-Transfer-Encoding: base64",
    `Content-Disposition: ${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeFilenameParam(filename)}`,
  ];
  if (cid) headers.push(`Content-ID: <${cid}>`, "X-Attachment-Id: " + cid);
  headers.push("", wrapBase64(encodeBase64(data)));
  return headers.join("\r\n");
}

function makeBoundary(): string {
  return `=_bunmail_${Date.now().toString(36)}_${crypto
    .randomUUID()
    .replace(/-/g, "")
    .slice(0, 16)}`;
}

function multipart(subtype: string, parts: string[], extra: string[] = []): string {
  const boundary = makeBoundary();
  const body =
    parts.map((part) => `--${boundary}\r\n${part}\r\n`).join("") +
    `--${boundary}--\r\n`;
  return [
    `Content-Type: multipart/${subtype};${extra.length ? ` ${extra.join("; ")};` : ""} boundary="${boundary}"`,
    "",
    body,
  ].join("\r\n");
}

function makeMessageId(from: string): string {
  const domain = from.split("@")[1]?.replace(/[^A-Za-z0-9.-]/g, "") || "bunmail.local";
  return `<${Date.now().toString(36)}.${crypto.randomUUID()}@${domain}>`;
}

export function buildMessage(input: BuildMessageInput): BuiltMessage {
  const from = { ...input.from, address: input.from.address.toLowerCase() };
  if (!isValidAddress(from.address)) throw new AppError("send.from_invalid");

  const to = [...new Set(input.to.map((item) => item.trim().toLowerCase()).filter(Boolean))];
  const cc = [
    ...new Set((input.cc ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean)),
  ].filter((address) => !to.includes(address));
  const bcc = [
    ...new Set((input.bcc ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean)),
  ].filter((address) => !to.includes(address) && !cc.includes(address));
  for (const address of [...to, ...cc, ...bcc]) {
    if (!isValidAddress(address)) {
      throw new AppError("send.recipient_invalid", { addresses: address });
    }
  }
  const envelope = [...new Set([...to, ...cc, ...bcc])];
  if (!envelope.length && !input.draft) throw new AppError("send.recipient_required");

  const subject = input.subject?.trim() ?? "";
  if (Buffer.byteLength(subject, "utf8") > MAX_SUBJECT_BYTES) {
    throw new AppError("send.subject_too_long");
  }

  const attachments = (input.attachments ?? []).map(guardAttachment);
  const totalAttachmentBytes = attachments.reduce((sum, item) => sum + item.data.byteLength, 0);
  if (totalAttachmentBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
    throw new AppError("attachment.total_too_large", { max: MAX_TOTAL_ATTACHMENT_MB });
  }

  const extracted = input.html ? extractInlineImages(input.html) : { html: "", inline: [] };
  const inlineBytes = extracted.inline.reduce((sum, item) => sum + item.data.byteLength, 0);
  if (totalAttachmentBytes + inlineBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
    throw new AppError("attachment.total_with_images_too_large", {
      max: MAX_TOTAL_ATTACHMENT_MB,
    });
  }
  const text = (
    input.text?.trim() ? input.text : htmlToText(extracted.html || input.html || "")
  ).replace(/\r\n?/g, "\n");
  const html = extracted.html.trim();
  const messageId = input.messageId ?? makeMessageId(from.address);
  const date = input.date ?? new Date();

  let body: string;
  if (html) {
    const alternative = multipart("alternative", [textPart(text), htmlPart(html)]);
    let root = alternative;
    if (extracted.inline.length) {
      root = multipart("related", [
        alternative,
        ...extracted.inline.map((image) =>
          attachmentPart(image.data, image.filename, image.mimeType, "inline", image.cid),
        ),
      ]);
    }
    if (attachments.length) {
      root = multipart("mixed", [
        root,
        ...attachments.map((attachment) =>
          attachmentPart(
            attachment.data,
            attachment.filename,
            attachment.mimeType,
            "attachment",
          ),
        ),
      ]);
    }
    body = root;
  } else {
    const plain = textPart(text);
    body = attachments.length
      ? multipart("mixed", [
          plain,
          ...attachments.map((attachment) =>
            attachmentPart(
              attachment.data,
              attachment.filename,
              attachment.mimeType,
              "attachment",
            ),
          ),
        ])
      : plain;
  }

  const headers = [
    `Date: ${date.toUTCString()}`,
    `From: ${formatMailbox(from)}`,
    foldHeader(
      "To",
      to.length ? to.join(", ") : "undisclosed-recipients:;",
    ),
  ];
  if (cc.length) headers.push(foldHeader("Cc", cc.join(", ")));
  // A normal sent message never exposes Bcc; a draft has to, otherwise the
  // blind recipients would be lost as soon as the composer is closed.
  if (input.draft && bcc.length) headers.push(foldHeader("Bcc", bcc.join(", ")));
  headers.push(
    `Subject: ${encodeHeaderValue(subject)}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
    `X-Mailer: Bun Mail ${APP_VERSION}`,
  );
  if (input.inReplyTo?.trim()) {
    headers.push(`In-Reply-To: ${cleanHeaderValue(input.inReplyTo)}`);
  }
  const references = [
    ...new Set(
      (input.references ?? [])
        .map((item) => cleanHeaderValue(item))
        .filter(Boolean),
    ),
  ];
  if (references.length) {
    headers.push(foldHeader("References", references.join(" ").slice(0, 8000)));
  }

  const raw = `${headers.join("\r\n")}\r\n${body}${body.endsWith("\r\n") ? "" : "\r\n"}`;
  return {
    raw,
    messageId,
    messageSize: Buffer.byteLength(raw, "utf8"),
    subject,
    envelope,
  };
}