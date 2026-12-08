import { NO_SUBJECT_SENTINEL } from "../../shared/types.ts";
import PostalMime from "postal-mime";
import type { Participant } from "../../shared/types.ts";
import { parseAddressList, makeSnippet } from "../util.ts";

export interface ParsedAttachment {
  filename: string;
  mimeType: string;
  content: Uint8Array;
  contentId?: string;
  isInline: boolean;
  size: number;
}

export interface ParsedMessage {
  subject: string;
  from: Participant[];
  to: Participant[];
  cc: Participant[];
  date: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  html: string | null;
  text: string | null;
  snippet: string;
  headers: string;
  attachments: ParsedAttachment[];
}

function headerValue(
  headers: Array<{ key: string; value: string }> | undefined,
  key: string,
): string | null {
  if (!headers) return null;
  const found = headers.find((h) => h.key.toLowerCase() === key);
  return found?.value ?? null;
}

export async function parseMessage(source: Uint8Array | ArrayBuffer | string): Promise<ParsedMessage> {
  const email = await PostalMime.parse(source as never, {
    attachmentEncoding: "arraybuffer",
  });

  const headers = (email.headers ?? []).map((h) => ({ key: h.key, value: h.value }));
  const headerText = headers.map((h) => `${h.key}: ${h.value}`).join("\n");

  const messageId =
    headerValue(headers, "message-id") ?? (email.messageId as string | undefined) ?? null;
  const inReplyTo = headerValue(headers, "in-reply-to") ?? null;
  const referencesRaw = headerValue(headers, "references");
  const references = referencesRaw
    ? [...referencesRaw.matchAll(/<[^>]+>/g)].map((m) => m[0])
    : [];

  const attachments: ParsedAttachment[] = [];
  for (const [index, att] of (email.attachments ?? []).entries()) {
    const content = new Uint8Array(att.content as ArrayBuffer);
    const isInline = att.disposition === "inline" && Boolean(att.contentId);
    attachments.push({
      filename: att.filename || `attachment-${index + 1}`,
      mimeType: att.mimeType || "application/octet-stream",
      content,
      contentId: att.contentId ?? undefined,
      isInline,
      size: content.byteLength,
    });
  }

  return {
    subject: (email.subject ?? "").trim() || NO_SUBJECT_SENTINEL,
    from: parseAddressList(email.from),
    to: parseAddressList(email.to),
    cc: parseAddressList(email.cc),
    date: email.date ? new Date(email.date).toISOString() : null,
    messageId: messageId ? messageId.trim() : null,
    inReplyTo: inReplyTo ? inReplyTo.trim() : null,
    references,
    html: email.html ?? null,
    text: email.text ?? null,
    snippet: makeSnippet(email.text, email.html),
    headers: headerText,
    attachments,
  };
}