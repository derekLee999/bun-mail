import { describe, expect, test } from "bun:test";
import type { Attachment } from "../shared/types.ts";
import {
  buildInlineAttachmentMap,
  contentIdFromSrc,
  inlineAttachmentKey,
  normalizeContentId,
} from "../web/src/lib/inline-images.ts";

function attachment(overrides: Partial<Attachment> & { id: number }): Attachment {
  return {
    messageId: 1,
    filename: `part-${overrides.id}.png`,
    mimeType: "image/png",
    size: 100,
    isInline: true,
    ...overrides,
  };
}

describe("content id normalisation", () => {
  test("strips the angle brackets of the header form", () => {
    expect(normalizeContentId("<logo@example.com>")).toBe("logo@example.com");
    expect(normalizeContentId(" <logo@example.com> ")).toBe("logo@example.com");
  });

  test("trims and lower-cases", () => {
    expect(normalizeContentId("  Logo@Example.COM ")).toBe("logo@example.com");
  });

  test("decodes a percent-encoded cid URL", () => {
    expect(normalizeContentId("image%201.png")).toBe("image 1.png");
    expect(normalizeContentId("%3Clogo%40example.com%3E")).toBe("<logo@example.com>");
  });

  test("keeps a malformed escape as it is", () => {
    expect(normalizeContentId("100%25%zz")).toBe("100%25%zz");
  });

  test("an angle bracket on one side only is left alone", () => {
    expect(normalizeContentId("<logo@example.com")).toBe("<logo@example.com");
  });
});

describe("cid image sources", () => {
  test("reads the id of a cid src, whatever the case", () => {
    expect(contentIdFromSrc("cid:logo@example.com")).toBe("logo@example.com");
    expect(contentIdFromSrc("CID:Logo@Example.com")).toBe("logo@example.com");
    expect(contentIdFromSrc(" cid:<logo@example.com> ")).toBe("logo@example.com");
  });

  test("an empty cid src normalises to an empty id", () => {
    expect(contentIdFromSrc("cid:")).toBe("");
  });

  test("other schemes are not cid images", () => {
    expect(contentIdFromSrc("https://example.com/a.png")).toBeNull();
    expect(contentIdFromSrc("data:image/png;base64,AA==")).toBeNull();
    expect(contentIdFromSrc("")).toBeNull();
  });
});

describe("inline attachment map", () => {
  test("keys every attachment that carries a content id", () => {
    const map = buildInlineAttachmentMap([
      attachment({ id: 1, contentId: "<Logo@Example.com>" }),
      attachment({ id: 2, filename: "report.pdf", isInline: false }),
      attachment({ id: 3, contentId: "chart%201.png" }),
    ]);
    expect([...map.keys()]).toEqual(["logo@example.com", "chart 1.png"]);
    expect(map.get("logo@example.com")?.id).toBe(1);
  });

  test("the first part wins when two claim the same id", () => {
    const map = buildInlineAttachmentMap([
      attachment({ id: 1, contentId: "logo@example.com" }),
      attachment({ id: 2, contentId: "<LOGO@example.com>" }),
    ]);
    expect(map.size).toBe(1);
    expect(map.get("logo@example.com")?.id).toBe(1);
  });

  test("empty ids and an empty list yield an empty map", () => {
    expect(buildInlineAttachmentMap([attachment({ id: 1, contentId: "" })]).size).toBe(0);
    expect(buildInlineAttachmentMap([]).size).toBe(0);
  });
});

describe("inline map cache key", () => {
  test("is empty for an empty map", () => {
    expect(inlineAttachmentKey(new Map())).toBe("");
  });

  test("is stable for the same map", () => {
    const build = () =>
      buildInlineAttachmentMap([attachment({ id: 7, contentId: "logo@example.com" })]);
    expect(inlineAttachmentKey(build())).toBe(inlineAttachmentKey(build()));
  });

  test("changes when an attachment id or a content id changes", () => {
    const first = buildInlineAttachmentMap([attachment({ id: 7, contentId: "logo@x" })]);
    const otherId = buildInlineAttachmentMap([attachment({ id: 8, contentId: "logo@x" })]);
    const otherCid = buildInlineAttachmentMap([attachment({ id: 7, contentId: "logo@y" })]);
    const more = buildInlineAttachmentMap([
      attachment({ id: 7, contentId: "logo@x" }),
      attachment({ id: 9, contentId: "icon@x" }),
    ]);
    const key = inlineAttachmentKey(first);
    expect(inlineAttachmentKey(otherId)).not.toBe(key);
    expect(inlineAttachmentKey(otherCid)).not.toBe(key);
    expect(inlineAttachmentKey(more)).not.toBe(key);
  });
});
