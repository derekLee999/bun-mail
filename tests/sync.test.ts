import { describe, expect, test } from "bun:test";
import { mailboxRole } from "../src/imap/sync.ts";
import { parseReferences } from "../src/util.ts";

describe("mailbox roles", () => {
  test("maps special-use flags", () => {
    expect(mailboxRole("INBOX", "\\Inbox")).toBe("inbox");
    expect(mailboxRole("[Gmail]/Sent Mail", "\\Sent")).toBe("sent");
    expect(mailboxRole("Foo", "\\Trash")).toBe("trash");
    expect(mailboxRole("Foo", "\\Junk")).toBe("spam");
  });

  test("falls back to common folder names", () => {
    expect(mailboxRole("INBOX")).toBe("inbox");
    expect(mailboxRole("[Gmail]/Sent Mail")).toBe("sent");
    expect(mailboxRole("已发送")).toBe("sent");
    expect(mailboxRole("Drafts")).toBe("drafts");
    expect(mailboxRole("已删除")).toBe("trash");
    expect(mailboxRole("垃圾邮件")).toBe("spam");
    expect(mailboxRole("Archive")).toBe("archive");
    expect(mailboxRole("Receipts")).toBe("custom");
  });
});

describe("reference parsing", () => {
  test("collects header references, in-reply-to and message id", () => {
    const refs = parseReferences(
      "<root@example.com> <parent@example.com>",
      "<parent@example.com>",
      "<self@example.com>",
    );
    expect(refs).toEqual([
      "<root@example.com>",
      "<parent@example.com>",
      "<self@example.com>",
    ]);
  });

  test("accepts arrays and plain ids", () => {
    const refs = parseReferences(["<a@x>", "<b@x>"], "<b@x>", "<c@x>");
    expect(refs).toEqual(["<a@x>", "<b@x>", "<c@x>"]);
  });
});
