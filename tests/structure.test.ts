import { describe, expect, test } from "bun:test";
import type { MessageStructureObject } from "imapflow";
import {
  attachmentParts,
  bodyTextParts,
  decodeCharset,
  decodeTransfer,
  decodedSize,
  flattenStructure,
  isInlinePart,
  parseStructure,
} from "../src/imap/structure.ts";

const leaf = (
  type: string,
  part: string,
  extra: Partial<MessageStructureObject> = {},
): MessageStructureObject => ({ part, type, encoding: "7bit", size: 100, ...extra });

const alternative: MessageStructureObject = {
  type: "multipart/alternative",
  childNodes: [
    leaf("text/plain", "1.1", { encoding: "quoted-printable", size: 42 }),
    leaf("text/html", "1.2", { encoding: "base64", size: 400, parameters: { charset: "UTF-8" } }),
  ],
};

const mixed: MessageStructureObject = {
  type: "multipart/mixed",
  childNodes: [
    { type: "multipart/alternative", part: "1", childNodes: alternative.childNodes },
    {
      part: "2",
      type: "application/pdf",
      encoding: "base64",
      size: 4000,
      disposition: "attachment",
      dispositionParameters: { filename: "invoice.pdf" },
    },
    {
      part: "3",
      type: "image/png",
      encoding: "base64",
      size: 800,
      disposition: "inline",
      id: "<logo@example.com>",
      parameters: { name: "logo.png" },
    },
  ],
};

describe("flattening BODYSTRUCTURE", () => {
  test("a single-part message is its own part 1", () => {
    const parts = flattenStructure({
      type: "text/plain",
      encoding: "quoted-printable",
      size: 42,
      parameters: { charset: "UTF-8" },
    });
    expect(parts).toEqual([
      {
        id: "1",
        type: "text/plain",
        encoding: "quoted-printable",
        charset: "utf-8",
        disposition: null,
        filename: null,
        size: 42,
        contentId: null,
      },
    ]);
  });

  test("nested multiparts keep their IMAP part numbers", () => {
    expect(flattenStructure(alternative).map((part) => part.id)).toEqual(["1.1", "1.2"]);
    expect(flattenStructure(mixed).map((part) => part.id)).toEqual(["1.1", "1.2", "2", "3"]);
  });

  test("an embedded message stays one part", () => {
    const parts = flattenStructure({
      type: "multipart/mixed",
      childNodes: [
        leaf("text/plain", "1"),
        {
          part: "2",
          type: "message/rfc822",
          size: 5000,
          disposition: "attachment",
          childNodes: [leaf("text/plain", "2")],
        },
      ],
    });
    expect(parts.map((part) => `${part.id}:${part.type}`)).toEqual([
      "1:text/plain",
      "2:message/rfc822",
    ]);
  });

  test("missing or unreadable structures yield nothing", () => {
    expect(flattenStructure(null)).toEqual([]);
    expect(parseStructure(null)).toBeNull();
    expect(parseStructure("{not json")).toBeNull();
    expect(parseStructure('{"a":1}')).toBeNull();
    expect(parseStructure('[{"id":"1"}]')).toEqual([{ id: "1" }] as never);
  });
});

describe("telling body text from attachments", () => {
  test("picks the plain and HTML parts of the body", () => {
    const parts = flattenStructure(mixed);
    const body = bodyTextParts(parts);
    expect(body.text?.id).toBe("1.1");
    expect(body.html?.id).toBe("1.2");
    expect(attachmentParts(parts).map((part) => part.id)).toEqual(["2", "3"]);
  });

  test("a part explicitly marked as an attachment is not body text", () => {
    const parts = flattenStructure({
      type: "multipart/mixed",
      childNodes: [
        leaf("text/html", "1"),
        leaf("text/html", "2", { disposition: "attachment", dispositionParameters: { filename: "a.html" } }),
      ],
    });
    expect(bodyTextParts(parts).html?.id).toBe("1");
    expect(attachmentParts(parts).map((part) => part.filename)).toEqual(["a.html"]);
  });

  test("inline images and files carry their names, ids and sizes", () => {
    const parts = attachmentParts(flattenStructure(mixed));
    const [pdf, png] = parts;
    expect(pdf).toMatchObject({
      id: "2",
      type: "application/pdf",
      filename: "invoice.pdf",
      disposition: "attachment",
      contentId: null,
    });
    expect(png).toMatchObject({
      id: "3",
      type: "image/png",
      filename: "logo.png",
      disposition: "inline",
      contentId: "logo@example.com",
    });
    expect(isInlinePart(png)).toBe(true);
    expect(isInlinePart(pdf)).toBe(false);
    // base64 stores four bytes for every three.
    expect(decodedSize(pdf)).toBe(3000);
    expect(decodedSize(flattenStructure(leaf("text/plain", "1"))[0]!)).toBe(100);
  });
});

describe("decoding fetched parts", () => {
  test("base64, quoted-printable and plain bytes", () => {
    expect(decodeTransfer(Buffer.from("aGVs\r\nbG8=", "latin1"), "base64").toString()).toBe("hello");
    expect(
      decodeTransfer(Buffer.from("hello=20world=\r\n!=E4=BD=A0", "latin1"), "quoted-printable").toString(),
    ).toBe("hello world!你");
    expect(decodeTransfer(Buffer.from("raw"), "8bit").toString()).toBe("raw");
  });

  test("charsets, including labels TextDecoder does not know", () => {
    expect(decodeCharset(Buffer.from("你好", "utf8"), "utf-8")).toBe("你好");
    // "中文" in GBK.
    expect(decodeCharset(Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), "x-gbk")).toBe("中文");
    expect(decodeCharset(Buffer.from("你好", "utf8"), "x-unknown-charset")).toBe("你好");
  });
});
