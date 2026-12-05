import { describe, expect, test } from "bun:test";
import type { Attachment } from "../shared/types.ts";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  bytesToBase64,
  fitsAttachment,
  planForwardAttachments,
} from "../web/src/lib/attachments.ts";

const MB = 1024 * 1024;

function attachment(id: number, size: number, filename = `file-${id}.bin`): Attachment {
  return {
    id,
    messageId: 1,
    filename,
    mimeType: "application/octet-stream",
    size,
    isInline: false,
  };
}

describe("attachment limits", () => {
  test("one file may be 20 MB, the whole message 25 MB", () => {
    expect(fitsAttachment(0, MAX_ATTACHMENT_BYTES)).toBe(true);
    expect(fitsAttachment(0, MAX_ATTACHMENT_BYTES + 1)).toBe(false);
    expect(fitsAttachment(MAX_TOTAL_ATTACHMENT_BYTES - 1, 1)).toBe(true);
    expect(fitsAttachment(MAX_TOTAL_ATTACHMENT_BYTES, 1)).toBe(false);
  });
});

describe("planning a forward's attachments", () => {
  test("keeps everything that fits", () => {
    const plan = planForwardAttachments([
      attachment(1, 5 * MB),
      attachment(2, 20 * MB),
    ]);
    expect(plan.keep.map((item) => item.id)).toEqual([1, 2]);
    expect(plan.skipped).toEqual([]);
  });

  test("skips a file over 20 MB and still takes the smaller ones behind it", () => {
    const plan = planForwardAttachments([
      attachment(1, 21 * MB),
      attachment(2, 3 * MB),
    ]);
    expect(plan.keep.map((item) => item.id)).toEqual([2]);
    expect(plan.skipped.map((item) => item.id)).toEqual([1]);
  });

  test("stops adding once the 25 MB total is reached", () => {
    const plan = planForwardAttachments([
      attachment(1, 20 * MB),
      attachment(2, 5 * MB),
      attachment(3, 1 * MB),
    ]);
    expect(plan.keep.map((item) => item.id)).toEqual([1, 2]);
    expect(plan.skipped.map((item) => item.id)).toEqual([3]);
  });

  test("counts what the composer already holds", () => {
    const plan = planForwardAttachments([attachment(1, 6 * MB)], 20 * MB);
    expect(plan.keep).toEqual([]);
    expect(plan.skipped.map((item) => item.id)).toEqual([1]);
  });

  test("an unknown size does not block the file", () => {
    const plan = planForwardAttachments([attachment(1, 0)]);
    expect(plan.keep.map((item) => item.id)).toEqual([1]);
  });

  test("a message without attachments plans nothing", () => {
    expect(planForwardAttachments([])).toEqual({ keep: [], skipped: [] });
  });
});

describe("base64 of raw bytes", () => {
  test("round-trips small and large buffers", () => {
    for (const size of [0, 1, 2, 3, 0x8000 - 1, 0x8000, 0x8000 + 1, 100_000]) {
      const bytes = new Uint8Array(size);
      for (let index = 0; index < size; index += 1) bytes[index] = (index * 31 + 7) & 0xff;
      const decoded = Buffer.from(bytesToBase64(bytes), "base64");
      expect(decoded.length).toBe(size);
      expect(decoded.equals(Buffer.from(bytes))).toBe(true);
    }
  });
});
