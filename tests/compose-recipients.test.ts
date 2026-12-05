import { describe, expect, test } from "bun:test";
import {
  replyRecipients,
  replySubject,
  type ReplySource,
} from "../web/src/lib/compose.ts";

// Every configured account counts as "you", not only the sender's account.
const own = ["Me@Example.com", "alias@example.com"];

function message(overrides: Partial<ReplySource> = {}): ReplySource {
  return {
    from: { name: "张三", address: "zhang@example.com" },
    to: [{ address: "me@example.com" }],
    cc: [],
    replyTo: [],
    ...overrides,
  };
}

describe("reply recipients", () => {
  test("a reply without Reply-To goes to the sender", () => {
    expect(replyRecipients(message(), own, "reply")).toEqual({
      to: ["zhang@example.com"],
      cc: [],
    });
  });

  test("a Reply-To header replaces the sender", () => {
    const source = message({
      replyTo: [
        { address: "List@Example.com" },
        { address: "list@example.com" },
        { address: "owner@example.com" },
      ],
    });
    expect(replyRecipients(source, own, "reply").to).toEqual([
      "list@example.com",
      "owner@example.com",
    ]);
  });

  test("your own message replies to the first original recipient", () => {
    const source = message({
      from: { address: "me@example.com" },
      to: [{ address: "zhang@example.com" }, { address: "li@example.com" }],
      replyTo: [{ address: "noreply@example.com" }],
    });
    expect(replyRecipients(source, own, "reply").to).toEqual(["zhang@example.com"]);
  });

  test("your own message without recipients falls back to your address", () => {
    const source = message({ from: { address: "me@example.com" }, to: [] });
    expect(replyRecipients(source, own, "reply").to).toEqual(["me@example.com"]);
  });

  test("reply all copies everyone else but not you or the To line", () => {
    const source = message({
      to: [{ address: "me@example.com" }, { address: "Li@example.com" }],
      cc: [{ address: "wang@example.com" }, { address: "zhang@example.com" }],
    });
    expect(replyRecipients(source, own, "all")).toEqual({
      to: ["zhang@example.com"],
      cc: ["li@example.com", "wang@example.com"],
    });
  });

  test("reply all honours Reply-To and drops the addresses it moved to To", () => {
    const source = message({
      replyTo: [{ address: "list@example.com" }],
      to: [{ address: "list@example.com" }, { address: "alias@example.com" }],
      cc: [{ address: "wang@example.com" }],
    });
    expect(replyRecipients(source, own, "all")).toEqual({
      to: ["list@example.com"],
      cc: ["wang@example.com"],
    });
  });

  test("reply all leaves Cc out when nobody is left", () => {
    const source = message({ to: [{ address: "me@example.com" }] });
    expect(replyRecipients(source, own, "all")).toEqual({
      to: ["zhang@example.com"],
      cc: [],
    });
  });

  test("a forward starts without recipients", () => {
    const source = message({ replyTo: [{ address: "list@example.com" }] });
    expect(replyRecipients(source, own, "forward")).toEqual({ to: [], cc: [] });
  });

  test("addresses of other accounts count as your own", () => {
    const source = message({
      to: [{ address: "alias@example.com" }, { address: "li@example.com" }],
    });
    expect(replyRecipients(source, own, "all").cc).toEqual(["li@example.com"]);
  });

  test("a message without a Reply-To header is treated as having none", () => {
    const source: ReplySource = {
      from: { address: "zhang@example.com" },
      to: [],
      cc: [],
    };
    expect(replyRecipients(source, own, "reply").to).toEqual(["zhang@example.com"]);
  });
});

describe("reply and forward subjects", () => {
  test("a reply adds Re: once", () => {
    expect(replySubject("周报", "reply")).toBe("Re: 周报");
    expect(replySubject("Re: 周报", "reply")).toBe("Re: 周报");
    expect(replySubject("RE: 周报", "reply")).toBe("RE: 周报");
    expect(replySubject("  re: 周报", "reply")).toBe("  re: 周报");
  });

  test("a forward adds Fwd: unless a prefix is already there", () => {
    expect(replySubject("周报", "forward")).toBe("Fwd: 周报");
    expect(replySubject("Fwd: 周报", "forward")).toBe("Fwd: 周报");
    expect(replySubject("FWD: 周报", "forward")).toBe("FWD: 周报");
    expect(replySubject("fw: 周报", "forward")).toBe("fw: 周报");
    expect(replySubject("Re: 周报", "forward")).toBe("Re: 周报");
  });

  test("an empty subject still gets its prefix", () => {
    expect(replySubject("", "reply")).toBe("Re: ");
    expect(replySubject("", "forward")).toBe("Fwd: ");
  });
});
