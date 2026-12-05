import type { MessageStructureObject } from "imapflow";

/**
 * One MIME leaf of a message, as stored in `message.structure_json`. Knowing
 * the leaves lets the client fetch the body text without downloading the
 * attachments, and download a single attachment later by its part id.
 */
export interface MessagePart {
  /** IMAP part id used in `BODY[<id>]`. */
  id: string;
  /** Lower-case content type, e.g. "text/html". */
  type: string;
  /** Lower-case content-transfer-encoding. */
  encoding: string;
  /** Lower-case charset parameter; "utf-8" when the part does not say. */
  charset: string;
  disposition: "attachment" | "inline" | null;
  filename: string | null;
  /** Size in bytes as the server reports it, i.e. before transfer decoding. */
  size: number;
  contentId: string | null;
}

/**
 * Flattens an IMAP BODYSTRUCTURE tree into its leaves. A single-part message
 * is its own part "1"; an embedded message/rfc822 stays one part (its wrapper)
 * instead of exposing the encapsulated message's leaves.
 */
export function flattenStructure(
  node: MessageStructureObject | null | undefined,
): MessagePart[] {
  const parts: MessagePart[] = [];
  if (!node) return parts;
  const walk = (item: MessageStructureObject, id: string) => {
    if (item.type.startsWith("multipart/") && item.childNodes?.length) {
      for (const child of item.childNodes) walk(child, child.part ?? id);
      return;
    }
    const disposition =
      item.disposition === "attachment" || item.disposition === "inline"
        ? item.disposition
        : null;
    parts.push({
      id: item.part ?? id,
      type: (item.type || "application/octet-stream").toLowerCase(),
      encoding: (item.encoding || "7bit").toLowerCase(),
      charset: (item.parameters?.charset || "utf-8").toLowerCase(),
      disposition,
      filename: item.dispositionParameters?.filename ?? item.parameters?.name ?? null,
      size: Number(item.size ?? 0) || 0,
      contentId: item.id ? item.id.replace(/^<|>$/g, "") : null,
    });
  };
  walk(node, "1");
  return parts;
}

export function parseStructure(json: string | null | undefined): MessagePart[] | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as MessagePart[]) : null;
  } catch {
    return null;
  }
}

/** The text parts that make up the readable body. */
export function bodyTextParts(parts: MessagePart[]): {
  html: MessagePart | null;
  text: MessagePart | null;
} {
  const isBody = (part: MessagePart) => part.disposition !== "attachment";
  return {
    html: parts.find((part) => part.type === "text/html" && isBody(part)) ?? null,
    text: parts.find((part) => part.type === "text/plain" && isBody(part)) ?? null,
  };
}

/** Every leaf that is not the readable body: files, inline images, embeds. */
export function attachmentParts(parts: MessagePart[]): MessagePart[] {
  const { html, text } = bodyTextParts(parts);
  return parts.filter((part) => part !== html && part !== text);
}

/** An inline part is one the HTML refers to by `cid:`. */
export function isInlinePart(part: MessagePart): boolean {
  return part.disposition === "inline" && part.contentId !== null;
}

/** Approximate size on disk, since the server reports the encoded size. */
export function decodedSize(part: MessagePart): number {
  if (part.encoding === "base64") return Math.floor(part.size * 0.75);
  return part.size;
}

function decodeQuotedPrintable(raw: Buffer): Buffer {
  const out: number[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const byte = raw[index]!;
    if (byte !== 0x3d) {
      out.push(byte);
      continue;
    }
    // "=" at the end of a line is a soft break; a part that simply ends on
    // "=" has no line to continue onto either.
    if (index + 1 >= raw.length) continue;
    if (raw[index + 1] === 0x0d && raw[index + 2] === 0x0a) {
      index += 2;
      continue;
    }
    if (raw[index + 1] === 0x0a) {
      index += 1;
      continue;
    }
    const hex = raw.subarray(index + 1, index + 3).toString("latin1");
    if (/^[0-9a-f]{2}$/i.test(hex)) {
      out.push(Number.parseInt(hex, 16));
      index += 2;
      continue;
    }
    out.push(byte);
  }
  return Buffer.from(out);
}

/**
 * Undoes the content-transfer-encoding. `BODY[...]` hands back the bytes the
 * server stores, so base64 and quoted-printable still have to be decoded.
 */
export function decodeTransfer(raw: Buffer, encoding: string): Buffer {
  if (encoding === "base64") {
    return Buffer.from(raw.toString("latin1").replace(/\s+/g, ""), "base64");
  }
  if (encoding === "quoted-printable") return decodeQuotedPrintable(raw);
  return raw;
}

/** Labels that WHATWG TextDecoder does not know, mapped to the ones it does. */
const CHARSET_ALIASES: Record<string, string> = {
  "x-gbk": "gbk",
  "gb_2312-80": "gbk",
  "gb2312": "gbk",
  cp936: "gbk",
  "ks_c_5601-1987": "euc-kr",
  "x-euc-kr": "euc-kr",
  "x-sjis": "shift_jis",
  "ms932": "shift_jis",
  "x-big5": "big5",
  "cp1252": "windows-1252",
  "utf8": "utf-8",
};

export function decodeCharset(raw: Buffer, charset: string): string {
  const label = CHARSET_ALIASES[charset] ?? charset;
  try {
    return new TextDecoder(label).decode(raw);
  } catch {
    // An unknown or malformed label: the bytes are usually UTF-8 in practice.
    return raw.toString("utf8");
  }
}
