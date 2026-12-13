import { describe, expect, test } from "bun:test";
import type { MessageDetail, ThreadSummary } from "../shared/types.ts";
import { listCode, messageCode } from "../web/src/lib/otp.ts";

const now = Date.now();
const minutes = (count: number) => new Date(now - count * 60_000).toISOString();

function thread(overrides: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id: 1,
    accountId: "acc",
    accountEmail: "code@example.com",
    accountColor: "#000",
    accountProvider: "imap",
    subject: "登录验证码",
    snippet: "您的验证码 482913",
    participants: [],
    lastDate: minutes(3),
    messageCount: 1,
    hasUnread: true,
    hasStarred: false,
    hasAttachment: false,
    inInbox: true,
    hasSent: false,
    hasDraft: false,
    isTrash: false,
    isSpam: false,
    latestMessageId: 10,
    otpCode: "482913",
    otpConfidence: 3,
    ...overrides,
  };
}

function message(overrides: Partial<MessageDetail> = {}): MessageDetail {
  return {
    id: 10,
    threadId: 1,
    accountId: "acc",
    mailboxPath: "INBOX",
    uid: 1,
    uidValidity: 1,
    messageId: null,
    inReplyTo: null,
    references: [],
    subject: "登录验证码",
    from: { address: "no-reply@example.com" },
    to: [],
    cc: [],
    replyTo: [],
    dateSent: null,
    dateReceived: minutes(3),
    snippet: "您的验证码 482913",
    size: 1000,
    hasAttachment: false,
    isUnread: true,
    isStarred: false,
    isAnswered: false,
    isDraft: false,
    bodyState: 1,
    showImages: false,
    otpCode: "482913",
    otpConfidence: 3,
    attachments: [],
    ...overrides,
  };
}

describe("the code a list row offers", () => {
  test("shows a fresh code", () => {
    expect(listCode(thread())).toBe("482913");
  });

  test("drops it once the mail is older than an hour", () => {
    expect(listCode(thread({ lastDate: minutes(61) }))).toBeNull();
  });

  test("a fresh reply does not revive an old code", () => {
    const row = thread({ lastDate: minutes(2), otpDate: minutes(200) });
    expect(listCode(row)).toBeNull();
    expect(listCode({ ...row, otpDate: minutes(5) })).toBe("482913");
  });

  test("keeps a medium-confidence code (a labelled four-digit one)", () => {
    expect(listCode(thread({ otpCode: "4092", otpConfidence: 2 }))).toBe("4092");
  });

  test("never shows a weak guess or an empty slot", () => {
    expect(listCode(thread({ otpConfidence: 1 }))).toBeNull();
    expect(listCode(thread({ otpCode: null }))).toBeNull();
    expect(listCode(thread({ otpCode: "  " }))).toBeNull();
  });
});

describe("the code the reader shows", () => {
  test("stays visible for an older mail but is marked stale", () => {
    const result = messageCode(message({ dateReceived: minutes(240) }));
    expect(result).toEqual({ code: "482913", fresh: false });
  });

  test("a recent mail is fresh", () => {
    expect(messageCode(message())).toEqual({ code: "482913", fresh: true });
  });

  test("nothing to show for a weak guess", () => {
    expect(messageCode(message({ otpConfidence: 1 }))).toBeNull();
    expect(messageCode(message({ otpCode: null }))).toBeNull();
  });
});
