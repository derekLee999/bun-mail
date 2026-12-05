// Attachment size limits and the pure parts of forwarding a message's files.

import type { Attachment } from "@shared/types";

/** Largest single file the composer and the send API accept. */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
/** Largest total payload of one message. */
export const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** Largest image pasted or dropped into the body. */
export const MAX_INLINE_IMAGE_BYTES = 8 * 1024 * 1024;

/** Whether one more file of `size` bytes still fits into `total` bytes. */
export function fitsAttachment(total: number, size: number): boolean {
  return size <= MAX_ATTACHMENT_BYTES && total + size <= MAX_TOTAL_ATTACHMENT_BYTES;
}

export interface ForwardPlan {
  /** Attachments that fit and will be downloaded. */
  keep: Attachment[];
  /** Attachments left out because of the size limits. */
  skipped: Attachment[];
}

/**
 * Which of a message's attachments a forward can carry. Files are taken in
 * order and only what does not fit is left out, so one huge file does not
 * block the smaller ones behind it.
 */
export function planForwardAttachments(
  attachments: readonly Attachment[],
  total = 0,
): ForwardPlan {
  const keep: Attachment[] = [];
  const skipped: Attachment[] = [];
  let used = total;
  for (const attachment of attachments) {
    const size = Math.max(0, attachment.size);
    if (!fitsAttachment(used, size)) {
      skipped.push(attachment);
      continue;
    }
    used += size;
    keep.push(attachment);
  }
  return { keep, skipped };
}

/**
 * Base64 of raw bytes. `String.fromCharCode` is applied in chunks because a
 * spread over a whole 20 MB file overflows the argument limit.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}
