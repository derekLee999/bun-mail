import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { bodyHasContentWithoutSignature } from "../web/src/lib/compose.ts";

// The helper reads the body through the DOM; linkedom provides the small
// subset it needs.
const globals = globalThis as unknown as { document?: Document };
let previousDocument: Document | undefined;

beforeAll(() => {
  previousDocument = globals.document;
  globals.document = parseHTML("<html><body></body></html>").document as unknown as Document;
});

afterAll(() => {
  if (previousDocument) globals.document = previousDocument;
  else delete globals.document;
});

const signature = '<div data-bunmail-signature="sig-1"><p>张三</p><p>此致</p></div>';

describe("body content without the signature", () => {
  test("an empty body has no content", () => {
    expect(bodyHasContentWithoutSignature("")).toBe(false);
    expect(bodyHasContentWithoutSignature("<p><br></p>")).toBe(false);
    expect(bodyHasContentWithoutSignature("<p>&nbsp;</p>")).toBe(false);
  });

  test("a body that only holds the signature has no content", () => {
    expect(bodyHasContentWithoutSignature(signature)).toBe(false);
    expect(bodyHasContentWithoutSignature(`<p><br></p>${signature}`)).toBe(false);
    expect(
      bodyHasContentWithoutSignature(
        '<div data-bunmail-signature="sig-2"><img src="data:image/png;base64,AA=="></div>',
      ),
    ).toBe(false);
  });

  test("text the user wrote counts", () => {
    expect(bodyHasContentWithoutSignature("<p>你好</p>")).toBe(true);
    expect(bodyHasContentWithoutSignature(`<p>你好</p>${signature}`)).toBe(true);
    expect(bodyHasContentWithoutSignature(`${signature}<p>你好</p>`)).toBe(true);
  });

  test("an inline image outside the signature counts", () => {
    expect(
      bodyHasContentWithoutSignature(
        `${signature}<p><img src="data:image/png;base64,AA=="></p>`,
      ),
    ).toBe(true);
  });

  test("a reply that only holds the quoted original has no content", () => {
    const reply =
      '<p><br></p><p class="bunmail-quote-header">张三 写道：</p>' +
      `<blockquote>原文</blockquote>${signature}`;
    expect(bodyHasContentWithoutSignature(reply)).toBe(false);
    // The signature sits above the quote by default and below it on request.
    expect(
      bodyHasContentWithoutSignature(
        '<p><br></p><p class="bunmail-quote-header">张三 写道：</p>' +
          `<blockquote>原文</blockquote>${signature}`,
      ),
    ).toBe(false);
  });

  test("text typed above the quote counts", () => {
    const reply =
      '<p>我周三之前给你</p><p class="bunmail-quote-header">张三 写道：</p>' +
      `<blockquote>原文</blockquote>${signature}`;
    expect(bodyHasContentWithoutSignature(reply)).toBe(true);
  });

  test("text typed between the quote header and the quote counts", () => {
    const reply =
      '<p class="bunmail-quote-header">张三 写道：</p><p>补充一句</p>' +
      "<blockquote>原文</blockquote>";
    expect(bodyHasContentWithoutSignature(reply)).toBe(true);
  });

  test("a blockquote without the reply header counts", () => {
    expect(bodyHasContentWithoutSignature("<blockquote>我自己写的引用</blockquote>")).toBe(true);
  });
});
