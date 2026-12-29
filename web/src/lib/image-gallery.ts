// The gallery a click on a picture opens: the message's own inline pictures
// in reading order, then its image attachments. A picture wrapped in a link is
// only part of the gallery when the link itself points at an image (then the
// link is the larger original), or when the user explicitly asked to see it —
// an article link must keep opening the article.

import type { Attachment } from "@shared/types";
import { isImageHref } from "./lightbox.ts";

/** One picture the viewer can show. `src` is already same-origin. */
export interface LightboxItem {
  key: string;
  src: string;
  /** The proxied larger original behind an image link, when it differs from `src`. */
  largeSrc?: string;
  alt: string;
  filename?: string;
  naturalWidth: number;
  naturalHeight: number;
}

/** Pictures smaller than this on their short side are decorations. */
const MIN_TILE = 48;
/** The picture that was clicked is accepted much smaller: the user chose it. */
const MIN_FOCUS = 16;

export type GalleryFocus =
  | { image: HTMLImageElement }
  | { attachment: Attachment };

export interface GalleryRequest {
  /** The message body's `.mail-html` element, or null when it is plain text. */
  root: ParentNode | null;
  attachments: readonly Attachment[];
  attachmentSrc: (attachment: Attachment) => string;
  /** Wraps a remote original so it loads through the local image proxy. */
  proxySrc: (url: string) => string;
  focus: GalleryFocus;
}

/** An attachment the viewer should offer as its own picture. */
export function isImageAttachment(attachment: Attachment): boolean {
  if (!/^image\//i.test(attachment.mimeType)) return false;
  // Inline parts are already on screen as `cid:` pictures in the body.
  return !attachment.isInline;
}

/**
 * Builds the gallery around `focus` and says which index to open. Returns
 * null when the clicked picture is not viewable at all (blocked, broken,
 * hidden, or too small to count as content).
 */
export function buildImageGallery(request: GalleryRequest): {
  items: LightboxItem[];
  index: number;
} | null {
  const { root, attachments, attachmentSrc, focus } = request;
  const items: LightboxItem[] = [];
  const elements: HTMLImageElement[] = [];
  const focusImage = "image" in focus ? focus.image : null;

  if (root) {
    let position = 0;
    for (const node of Array.from(root.querySelectorAll("img"))) {
      const index = position;
      position += 1;
      const img = node as HTMLImageElement;
      // Prefer the authored src: it is the form prepareHtml writes and the
      // one attachmentSrc returns in every build. currentSrc is absolute in
      // a real browser, which made the inline-attachment match miss there.
      const src = img.getAttribute("src") || img.currentSrc || img.src || "";
      // A blocked remote picture has its `src` removed and its source stashed;
      // it is not something the viewer can show yet.
      if (!src || img.getAttribute("data-blocked-src")) continue;
      const width = img.naturalWidth;
      const height = img.naturalHeight;
      if (!width || !height) continue;

      const rect = img.getBoundingClientRect();
      // A picture that takes no room on screen (hidden, or not laid out) is
      // not something the reader can point at.
      if (rect.width <= 0 || rect.height <= 0) continue;
      const shortSide = Math.min(rect.width, rect.height);
      if (shortSide < (img === focusImage ? MIN_FOCUS : MIN_TILE)) continue;

      const anchor = img.closest("a[href]");
      const href = anchor?.getAttribute("href")?.trim() ?? "";
      const imageLink = href ? isImageHref(href) : false;
      // A picture the author wrapped in an article link belongs to that link.
      if (anchor && !imageLink && img !== focusImage) continue;

      const item: LightboxItem = {
        key: `img:${index}`,
        src,
        alt: img.alt || "",
        naturalWidth: width,
        naturalHeight: height,
      };
      if (imageLink && href !== src) {
        // The link is an untrusted URL from the mail. The body images are
        // proxied (private hosts rejected, size capped), so the larger
        // original has to be proxied too instead of loaded directly.
        const absolute = href.startsWith("//") ? `https:${href}` : href;
        item.largeSrc = request.proxySrc(absolute);
      }
      items.push(item);
      elements.push(img);
    }
  }

  for (const attachment of attachments) {
    if (!isImageAttachment(attachment)) continue;
    items.push({
      key: `att:${attachment.id}`,
      src: attachmentSrc(attachment),
      alt: "",
      filename: attachment.filename,
      naturalWidth: 0,
      naturalHeight: 0,
    });
  }

  let index = -1;
  if (focusImage) {
    index = elements.indexOf(focusImage);
  } else if ("attachment" in focus) {
    const attachment = focus.attachment;
    const key = `att:${attachment.id}`;
    index = items.findIndex((item) => item.key === key);
    if (index < 0) {
      // An inline part already shown in the body is not listed twice; open
      // the copy that is on screen instead.
      const src = attachmentSrc(attachment);
      index = items.findIndex((item) => item.src === src);
    }
    if (index < 0 && /^image\//i.test(attachment.mimeType)) {
      // Attachment without a body copy (or outside the list's order).
      items.push({
        key,
        src: attachmentSrc(attachment),
        alt: "",
        filename: attachment.filename,
        naturalWidth: 0,
        naturalHeight: 0,
      });
      index = items.length - 1;
    }
  }

  if (index < 0 || !items.length) return null;
  return { items, index };
}
