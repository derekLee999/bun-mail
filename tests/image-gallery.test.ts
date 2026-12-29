import { describe, expect, test } from "bun:test";
import { DOMParser } from "linkedom";
import type { Attachment } from "../shared/types.ts";
import { imageProxyUrl } from "../web/src/api.ts";
import {
  buildImageGallery,
  isImageAttachment,
} from "../web/src/lib/image-gallery.ts";

function body(html: string): ParentNode {
  const doc = new DOMParser().parseFromString(
    `<div class="mail-html">${html}</div>`,
    "text/html",
  );
  return doc.querySelector(".mail-html") as unknown as ParentNode;
}

/** linkedom does not lay out or decode; give the pictures the numbers the
 * browser would provide. */
function measure(
  image: HTMLImageElement,
  naturalWidth = 800,
  naturalHeight = 600,
  displayed = 120,
): HTMLImageElement {
  Object.defineProperty(image, "naturalWidth", { value: naturalWidth, configurable: true });
  Object.defineProperty(image, "naturalHeight", { value: naturalHeight, configurable: true });
  image.getBoundingClientRect = () =>
    ({ width: displayed, height: displayed }) as unknown as DOMRect;
  return image;
}

function attachment(overrides: Partial<Attachment> & { id: number }): Attachment {
  return {
    messageId: 1,
    filename: `file-${overrides.id}.png`,
    mimeType: "image/png",
    size: 1000,
    isInline: false,
    ...overrides,
  };
}

const attachmentSrc = (item: Attachment): string => `/api/attachments/${item.id}?inline=1`;
const proxySrc = (url: string): string => `/api/image?url=${encodeURIComponent(url)}`;

test("the production proxy URL keeps remote originals off the WebView", () => {
  expect(imageProxyUrl("https://example.com/photo.jpg")).toBe(
    "/api/image?url=https%3A%2F%2Fexample.com%2Fphoto.jpg",
  );
});

describe("the gallery around a clicked picture", () => {
  test("takes the body's plain pictures in reading order", () => {
    const root = body(
      '<p><img src="/api/image?url=a" alt="Sunrise"></p>' +
        '<p><img src="/api/image?url=b" alt="Sunset"></p>',
    );
    const images = Array.from(root.querySelectorAll("img")) as unknown as HTMLImageElement[];
    images.forEach((image) => measure(image));

    const gallery = buildImageGallery({
      root,
      attachments: [],
      attachmentSrc,
      proxySrc,
      focus: { image: images[1]! },
    });
    expect(gallery?.items.map((item) => item.src)).toEqual([
      "/api/image?url=a",
      "/api/image?url=b",
    ]);
    expect(gallery?.index).toBe(1);
    expect(gallery?.items[0]?.alt).toBe("Sunrise");
  });

  test("skips decorations, blocked pictures and pictures that are article links", () => {
    const root = body(
      '<p><img src="/api/image?url=kept"></p>' +
        '<p><img src="/api/image?url=tiny"></p>' +
        '<a href="https://example.com/post"><img src="/api/image?url=article"></a>' +
        '<p><img data-blocked-src="https://example.com/a.png"></p>' +
        '<p><img src="/api/image?url=hidden"></p>',
    );
    const images = Array.from(root.querySelectorAll("img")) as unknown as HTMLImageElement[];
    measure(images[0]!, 800, 600, 120);
    measure(images[1]!, 800, 600, 20);
    measure(images[2]!, 800, 600, 120);
    measure(images[3]!, 800, 600, 0);

    const gallery = buildImageGallery({
      root,
      attachments: [],
      attachmentSrc,
      proxySrc,
      focus: { image: images[0]! },
    });
    expect(gallery?.items).toHaveLength(1);
    expect(gallery?.items[0]?.src).toBe("/api/image?url=kept");
  });

  test("the explicitly clicked article picture is included anyway", () => {
    const root = body(
      '<p><img src="/api/image?url=plain"></p>' +
        '<a href="https://example.com/post"><img src="/api/image?url=article"></a>',
    );
    const images = Array.from(root.querySelectorAll("img")) as unknown as HTMLImageElement[];
    images.forEach((image) => measure(image));

    const gallery = buildImageGallery({
      root,
      attachments: [],
      attachmentSrc,
      proxySrc,
      focus: { image: images[1]! },
    });
    expect(gallery?.items.map((item) => item.src)).toEqual([
      "/api/image?url=plain",
      "/api/image?url=article",
    ]);
    expect(gallery?.index).toBe(1);
    // The article link is still a page, not a larger picture.
    expect(gallery?.items[1]?.largeSrc).toBeUndefined();
  });

  test("an image link contributes its larger original", () => {
    const root = body(
      '<a href="https://example.com/photo-full.jpg"><img src="/api/image?url=thumb"></a>',
    );
    const image = (root.querySelectorAll("img")[0] ?? null) as unknown as HTMLImageElement;
    measure(image, 400, 300, 120);

    const gallery = buildImageGallery({
      root,
      attachments: [],
      attachmentSrc,
      proxySrc,
      focus: { image },
    });
    expect(gallery?.items[0]?.largeSrc).toBe(
      "/api/image?url=https%3A%2F%2Fexample.com%2Fphoto-full.jpg",
    );
    expect(gallery?.items[0]?.naturalWidth).toBe(400);
  });

  test("a protocol-relative image link is proxied as an https URL", () => {
    const root = body(
      '<a href="//cdn.example.com/photo.webp"><img src="/api/image?url=thumb"></a>',
    );
    const image = (root.querySelectorAll("img")[0] ?? null) as unknown as HTMLImageElement;
    measure(image, 400, 300, 120);

    const gallery = buildImageGallery({
      root,
      attachments: [],
      attachmentSrc,
      proxySrc,
      focus: { image },
    });
    expect(gallery?.items[0]?.largeSrc).toBe(
      "/api/image?url=https%3A%2F%2Fcdn.example.com%2Fphoto.webp",
    );
  });
});

describe("attachment pictures", () => {
  test("only image files that are not already in the body are offered", () => {
    expect(isImageAttachment(attachment({ id: 1 }))).toBe(true);
    expect(isImageAttachment(attachment({ id: 2, mimeType: "application/pdf" }))).toBe(false);
    expect(isImageAttachment(attachment({ id: 3, isInline: true }))).toBe(false);
  });

  test("attachments follow the body pictures and can be opened directly", () => {
    const root = body('<p><img src="/api/image?url=body"></p>');
    const image = (root.querySelectorAll("img")[0] ?? null) as unknown as HTMLImageElement;
    measure(image);
    const attachments = [
      attachment({ id: 11 }),
      attachment({ id: 12, mimeType: "application/pdf", filename: "report.pdf" }),
    ];

    const gallery = buildImageGallery({
      root,
      attachments,
      attachmentSrc,
      proxySrc,
      focus: { attachment: attachments[0]! },
    });
    expect(gallery?.items.map((item) => item.key)).toEqual(["img:0", "att:11"]);
    expect(gallery?.index).toBe(1);
    expect(gallery?.items[1]?.filename).toBe("file-11.png");
  });

  test("an inline part opens the copy already on screen instead of a duplicate", () => {
    const src = attachmentSrc(attachment({ id: 21, isInline: true }));
    const root = body(`<p><img src="${src}"></p>`);
    const image = (root.querySelectorAll("img")[0] ?? null) as unknown as HTMLImageElement;
    measure(image);
    // A real browser resolves currentSrc to an absolute URL, while the list
    // still hands over the relative attachment URL. The gallery must match
    // the authored src instead.
    Object.defineProperty(image, "currentSrc", {
      value: `http://localhost:5173${src}`,
      configurable: true,
    });

    const gallery = buildImageGallery({
      root,
      attachments: [attachment({ id: 21, isInline: true })],
      attachmentSrc,
      proxySrc,
      focus: { attachment: attachment({ id: 21, isInline: true }) },
    });
    expect(gallery?.items).toHaveLength(1);
    expect(gallery?.index).toBe(0);
  });

  test("a message with attachments only still opens", () => {
    const gallery = buildImageGallery({
      root: null,
      attachments: [attachment({ id: 31 })],
      attachmentSrc,
      proxySrc,
      focus: { attachment: attachment({ id: 31 }) },
    });
    expect(gallery?.items).toHaveLength(1);
    expect(gallery?.index).toBe(0);
  });

  test("a picture that is not viewable yields no gallery", () => {
    const root = body('<p><img src="/api/image?url=tiny"></p>');
    const image = (root.querySelectorAll("img")[0] ?? null) as unknown as HTMLImageElement;
    measure(image, 2, 2, 2);

    expect(
      buildImageGallery({ root, attachments: [], attachmentSrc, proxySrc, focus: { image } }),
    ).toBeNull();
  });
});
