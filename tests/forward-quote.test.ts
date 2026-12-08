import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import {
  bodyHasContentWithoutSignature,
  escapeHtml,
  forwardQuoteLines,
  type ForwardQuoteSource,
} from "../web/src/lib/compose.ts";

// The close confirmation reads the body through the DOM; linkedom provides
// the small subset it needs.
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

const message: ForwardQuoteSource = {
  from: { name: "张三", address: "zhang@example.com" },
  to: [{ address: "me@example.com" }, { address: "li@example.com" }],
  subject: "周报",
  dateSent: "2026-12-01T09:30:00.000Z",
  dateReceived: "2026-12-01T09:31:00.000Z",
};

/** The body App hands the composer for a forward, built the same way. */
function forwardBody(quoted: string, signature = ""): string {
  const header = forwardQuoteLines(message, "zh-CN").map(escapeHtml).join("<br>");
  const quote = quoted ? escapeHtml(quoted).replace(/\n/g, "<br>") : "";
  return (
    `<p><br></p><p class="bunmail-quote-header" style="color:#6f6f68;font-size:13px">${header}</p>` +
    `<blockquote style="margin:10px 0">${quote}</blockquote>${signature}`
  );
}

describe("forward quote header", () => {
  test("lists the original's sender, date, subject and recipients", () => {
    const lines = forwardQuoteLines(message, "zh-CN");
    expect(lines[0]).toBe("---------- 转发邮件 ----------");
    expect(lines).toHaveLength(5);
    expect(lines[1]).toBe("发件人：张三 <zhang@example.com>");
    expect(lines[2]).toContain("日期：");
    expect(lines[2]).toContain("2026");
    expect(lines[3]).toBe("主题：周报");
    expect(lines[4]).toBe("收件人：me、li");
  });

  test("falls back to the address and marks missing fields", () => {
    const lines = forwardQuoteLines({
      from: { address: "zhang@example.com" },
      to: [],
      subject: "",
      dateSent: null,
      dateReceived: "not-a-date",
    }, "zh-CN");
    expect(lines[1]).toBe("发件人：zhang <zhang@example.com>");
    expect(lines[2]).toBe("日期：");
    expect(lines[3]).toBe("主题：（无主题）");
    expect(lines[4]).toBe("收件人：（无）");
  });

  test("writes the header in English when the UI is in English", () => {
    const lines = forwardQuoteLines(message, "en");
    expect(lines[0]).toBe("---------- Forwarded message ----------");
    expect(lines[1]).toBe("From: 张三 <zhang@example.com>");
    expect(lines[2]).toMatch(/^Date: /);
    expect(lines[3]).toBe("Subject: 周报");
    expect(lines[4]).toBe("To: me and li");
  });
});

describe("forward body and the close confirmation", () => {
  test("a forward that only holds the quote asks nothing", () => {
    expect(bodyHasContentWithoutSignature(forwardBody("原文第一行\n原文第二行"))).toBe(false);
    expect(
      bodyHasContentWithoutSignature(
        forwardBody("原文", '<div data-bunmail-signature="sig-1"><p>张三</p></div>'),
      ),
    ).toBe(false);
  });

  test("a forward whose original has no text still asks nothing", () => {
    expect(bodyHasContentWithoutSignature(forwardBody(""))).toBe(false);
  });

  test("text typed above the quote counts", () => {
    const body = forwardBody("原文").replace("<p><br></p>", "<p>请看附件</p>");
    expect(bodyHasContentWithoutSignature(body)).toBe(true);
  });
});
