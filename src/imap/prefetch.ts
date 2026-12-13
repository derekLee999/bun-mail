import type { ImapFlow } from "imapflow";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ATTACHMENTS_DIR } from "../config.ts";
import {
  addAttachment,
  indexMessage,
  listAttachments,
  saveMessageBody,
  setAttachmentLocalPath,
  updateMessageAttachmentFlag,
  updateMessageSnippet,
  type AttachmentRow,
  type MessageRow,
} from "../db/repo.ts";
import { makeSnippet, safeFilename } from "../util.ts";
import { enrichOtpWithAi } from "../otp.ts";
import {
  attachmentParts,
  bodyTextParts,
  decodeCharset,
  decodeTransfer,
  decodedSize,
  flattenStructure,
  isInlinePart,
  parseStructure,
  type MessagePart,
} from "./structure.ts";

export interface TextBody {
  html: string | null;
  text: string | null;
  /** The structure the body was read from, for the attachment placeholders. */
  parts: MessagePart[];
}

function partBuffer(fetched: Map<string, Buffer>, id: string): Buffer | undefined {
  return fetched.get(id) ?? fetched.get(id.toUpperCase());
}

/**
 * Fetches a message's MIME structure, for mail stored before it was kept.
 * Metadata only: it says which parts are body text and which are files.
 */
export async function fetchStructure(
  client: ImapFlow,
  row: MessageRow,
): Promise<MessagePart[] | null> {
  const message = await client.fetchOne(
    row.uid,
    { uid: true, bodyStructure: true },
    { uid: true },
  );
  const structure = message ? message.bodyStructure : undefined;
  return structure ? flattenStructure(structure) : null;
}

/**
 * Fetches the message exactly as stored (RFC 822), for an .eml export.
 * Returns null when the server no longer has it.
 */
export async function fetchRawSource(
  client: ImapFlow,
  row: MessageRow,
): Promise<Buffer | null> {
  const message = await client.fetchOne(
    row.uid,
    { uid: true, source: true },
    { uid: true },
  );
  const raw = message ? message.source : undefined;
  return raw ? Buffer.from(raw) : null;
}

/**
 * Fetches only the readable parts of a message (text/plain and text/html).
 * Returns null when the structure is unknown or the server sent no text.
 */
export async function fetchTextBody(
  client: ImapFlow,
  row: MessageRow,
): Promise<TextBody | null> {
  const parts = parseStructure(row.structure_json);
  if (!parts) return null;
  const { html: htmlPart, text: textPart } = bodyTextParts(parts);
  const wanted = [htmlPart, textPart].filter((part): part is MessagePart => part !== null);
  if (!wanted.length) return null;

  const message = await client.fetchOne(
    row.uid,
    { bodyParts: wanted.map((part) => part.id) },
    { uid: true },
  );
  const fetched = message ? message.bodyParts : undefined;
  if (!fetched) return null;

  const read = (part: MessagePart | null): string | null => {
    if (!part) return null;
    const raw = partBuffer(fetched, part.id);
    return raw ? decodeCharset(decodeTransfer(raw, part.encoding), part.charset) : null;
  };
  const html = read(htmlPart);
  const text = read(textPart);
  if (html === null && text === null) return null;
  return { html, text, parts };
}

/**
 * Stores a prefetched body and lists the attachments its structure announces.
 * Those rows carry no file yet; opening one downloads that part on demand.
 */
export function storeTextBody(row: MessageRow, body: TextBody): void {
  saveMessageBody(row.id, { html: body.html, text: body.text, headers: "" });
  updateMessageSnippet(row.id, makeSnippet(body.text, body.html));
  if (!listAttachments(row.id).length) {
    const attachments = attachmentParts(body.parts);
    for (const [index, part] of attachments.entries()) {
      addAttachment({
        messageId: row.id,
        partId: part.id,
        filename: part.filename ?? `attachment-${index + 1}`,
        mimeType: part.type,
        size: decodedSize(part),
        contentId: part.contentId,
        isInline: isInlinePart(part),
        localPath: null,
      });
    }
    updateMessageAttachmentFlag(row.id, attachments.length > 0);
  }
  indexMessage(row.id);
  void enrichOtpWithAi(row.id).catch(() => {});
}

/**
 * Downloads one attachment by its part id. Returns null when the message has
 * no stored structure to look the part up in.
 */
export async function fetchAttachmentPart(
  client: ImapFlow,
  row: MessageRow,
  attachment: AttachmentRow,
): Promise<Buffer | null> {
  const part = parseStructure(row.structure_json)?.find(
    (item) => item.id === attachment.part_id,
  );
  if (!part) return null;
  const message = await client.fetchOne(row.uid, { bodyParts: [part.id] }, { uid: true });
  const fetched = message ? message.bodyParts : undefined;
  const raw = fetched ? partBuffer(fetched, part.id) : undefined;
  return raw ? decodeTransfer(raw, part.encoding) : null;
}

/** Writes a downloaded attachment next to the message's other files. */
export function storeAttachmentPart(
  accountId: string,
  row: MessageRow,
  attachment: AttachmentRow,
  content: Buffer,
  root: string = ATTACHMENTS_DIR,
): string {
  const dir = join(root, accountId, String(row.id));
  mkdirSync(dir, { recursive: true });
  const localPath = join(dir, `${attachment.part_id}-${safeFilename(attachment.filename)}`);
  writeFileSync(localPath, content);
  setAttachmentLocalPath(attachment.id, localPath, content.byteLength);
  return localPath;
}
