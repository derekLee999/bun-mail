import { describe, expect, test } from "bun:test";
import type { MailboxRole } from "@shared/types";
import { mailboxDisplayName } from "../web/src/lib/format.ts";

function mailbox(name: string, path: string, role: MailboxRole) {
  return { name, path, role };
}

describe("mailbox display names", () => {
  test("localizes INBOX", () => {
    expect(mailboxDisplayName(mailbox("INBOX", "INBOX", "inbox"))).toBe("收件箱");
  });

  test("localizes the Gmail special folders only", () => {
    expect(mailboxDisplayName(mailbox("Sent Mail", "[Gmail]/Sent Mail", "sent"))).toBe("已发送");
    expect(mailboxDisplayName(mailbox("Drafts", "[Gmail]/Drafts", "drafts"))).toBe("草稿箱");
    expect(mailboxDisplayName(mailbox("Spam", "[Gmail]/Spam", "spam"))).toBe("垃圾邮件");
    expect(mailboxDisplayName(mailbox("Trash", "[Gmail]/Trash", "trash"))).toBe("已删除");
    expect(mailboxDisplayName(mailbox("Starred", "[Gmail]/Starred", "custom"))).toBe("星标邮件");
  });

  test("leaves other folder names untouched", () => {
    expect(mailboxDisplayName(mailbox("已发送", "已发送", "sent"))).toBe("已发送");
    expect(mailboxDisplayName(mailbox("All Mail", "[Gmail]/All Mail", "all"))).toBe("All Mail");
    expect(mailboxDisplayName(mailbox("Archive", "Archive", "archive"))).toBe("Archive");
  });
});
