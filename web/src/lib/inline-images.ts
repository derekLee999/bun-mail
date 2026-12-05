// `cid:` images in a message body point at a part of the message itself, not
// at a remote server. The reader resolves them against the message's own
// attachment list; these helpers only build that lookup.

import type { Attachment } from "@shared/types";

/**
 * Content ids appear in three shapes: the header form `<logo@example.com>`,
 * the `cid:` URL form (sometimes percent-encoded) and whatever the server
 * stored. All of them are reduced to one comparable key.
 */
export function normalizeContentId(raw: string): string {
  let value = raw.trim();
  if (value.startsWith("<") && value.endsWith(">")) {
    value = value.slice(1, -1).trim();
  }
  try {
    value = decodeURIComponent(value);
  } catch {
    // A stray "%" is not an encoding error worth dropping the id for.
  }
  return value.toLowerCase();
}

/** The `cid:` part of an image `src`, or null when the src is not one. */
export function contentIdFromSrc(src: string): string | null {
  const match = /^cid:(.*)$/i.exec(src.trim());
  return match ? normalizeContentId(match[1]) : null;
}

/**
 * Every attachment that carries a content id, keyed by its normalised form.
 * The first attachment wins when two parts claim the same id.
 */
export function buildInlineAttachmentMap(
  attachments: readonly Attachment[],
): Map<string, Attachment> {
  const map = new Map<string, Attachment>();
  for (const attachment of attachments) {
    if (!attachment.contentId) continue;
    const key = normalizeContentId(attachment.contentId);
    if (!key || map.has(key)) continue;
    map.set(key, attachment);
  }
  return map;
}

/**
 * A short digest of the map for the prepared-HTML cache key: a message whose
 * attachment list arrives later must be prepared again.
 */
export function inlineAttachmentKey(map: Map<string, Attachment>): string {
  if (!map.size) return "";
  let hash = 2166136261;
  for (const [contentId, attachment] of map) {
    const entry = `${contentId}=${attachment.id};`;
    for (let index = 0; index < entry.length; index += 1) {
      hash ^= entry.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
  }
  return `${map.size}:${hash >>> 0}`;
}
