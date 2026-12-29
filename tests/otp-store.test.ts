import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { ingestMessage } from "../src/imap/sync.ts";
import { dismissOtpForMessage, refreshStoredOtpCodes, worthAiLookup } from "../src/otp.ts";
import { OTP_HIGH, OTP_MEDIUM } from "../shared/otp.ts";

// The two mails that started this: one letters-only code in an English mail,
// one short token in a Chinese mail, both stored through the normal sync path.
const GRAVATAR = {
  from: { name: "Gravatar", address: "donotreply@gravatar.example" },
  subject: "KKAGLQ is your Gravatar code",
  html:
    "<p>Your one time code is below.</p>" +
    '<div style="letter-spacing:12px">K K A G L Q</div>' +
    "<p>This code will expire in 5 minutes.</p>",
  snippet: "Verify your email to continue Your one time code is below. K K A G L Q",
};

const STEAM = {
  from: { name: "Steam 客服", address: "noreply@steam.example" },
  subject: "您的 Steam 帐户：来自新网页或移动设备的访问",
  html: "<p>此处是您访问帐户所需的 Steam 令牌验证码：</p><div><div>请求来自</div><div>香港</div><div>35VWX</div></div>",
  snippet: "mygirlcomeon, 看起来您正在尝试使用新设备登录。此处是您访问帐户所需的 Steam 令牌验证码：请求来自 香港 35VWX",
};

const dir = mkdtempSync(join(tmpdir(), "bunmail-otp-"));
const inbox = "INBOX";
const UID_VALIDITY = 7;
let nextUid = 1;

function seedAccount(): void {
  repo.insertAccount({
    id: "acc-1",
    email: "code@example.com",
    display_name: "code",
    provider: "imap",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
  repo.replaceMailboxes("acc-1", [
    { path: inbox, name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
  ]);
}

function store(
  mail: {
    from: { name: string; address: string };
    subject: string;
    messageId?: string;
    inReplyTo?: string;
  },
  at: Date = new Date(),
): number {
  return ingestMessage({
    accountId: "acc-1",
    mailboxPath: inbox,
    role: "inbox",
    uidValidity: UID_VALIDITY,
    msg: {
      uid: nextUid++,
      size: 4096,
      flags: new Set<string>(),
      internalDate: at,
      envelope: {
        subject: mail.subject,
        from: [mail.from],
        to: [{ address: "code@example.com" }],
        ...(mail.messageId ? { messageId: mail.messageId } : {}),
        ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}),
      },
    },
  });
}

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  seedAccount();
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("one-time codes through the sync path", () => {
  test("the Gravatar mail is read from the subject before any body arrives", () => {
    const id = store(GRAVATAR);
    // The code is in the subject, so the row is labelled as soon as the
    // headers are stored, without waiting for a preview or a body.
    expect(repo.getMessageRow(id)?.otp_code).toBe("KKAGLQ");

    // What `fillPreviews` does for mail the list has not shown yet.
    repo.updateMessageSnippet(id, GRAVATAR.snippet);
    repo.indexMessage(id);

    const row = repo.getMessageRow(id)!;
    expect(row.otp_code).toBe("KKAGLQ");
    expect(row.otp_confidence).toBe(OTP_HIGH);
  });

  test("the Steam mail reads the code out of the body once it is cached", () => {
    const id = store(STEAM);
    repo.updateMessageSnippet(id, STEAM.snippet);
    repo.indexMessage(id);

    repo.saveMessageBody(id, { html: STEAM.html, text: null, headers: "" });
    repo.indexMessage(id);

    const row = repo.getMessageRow(id)!;
    expect(row.otp_code).toBe("35VWX");
    expect(row.otp_confidence).toBe(OTP_HIGH);
  });

  test("the list row carries the newest code of the conversation", () => {
    const threadId = repo.getMessageRow(1)?.thread_id;
    expect(threadId).toBeDefined();
    const { rows } = repo.listThreadRows({
      view: "unified",
      limit: 20,
      offset: 0,
    });
    const gravatarRow = rows.find((row) => row.id === threadId);
    expect(gravatarRow?.otp_code).toBe("KKAGLQ");
    expect(gravatarRow?.otp_confidence).toBe(OTP_HIGH);
  });

  test("dismissing a mail silences the sender's next code too", () => {
    const id = store({ ...GRAVATAR, subject: "QWERTY is your Gravatar code" });
    repo.updateMessageSnippet(id, "Your one time code is below. Q W E R T Y");
    repo.indexMessage(id);
    expect(repo.getMessageRow(id)?.otp_code).toBe("QWERTY");

    dismissOtpForMessage(id);

    // Every copy already stored loses its code...
    expect(repo.getMessageRow(1)?.otp_code).toBeNull();
    expect(repo.getMessageRow(id)?.otp_code).toBeNull();

    // ...and a later mail of the same shape is not read for a code at all.
    const later = store({ ...GRAVATAR, subject: "ZXCVBN is your Gravatar code" });
    repo.updateMessageSnippet(later, "Your one time code is below. Z X C V B N");
    repo.indexMessage(later);
    expect(repo.getMessageRow(later)?.otp_code).toBeNull();
  });

  test("an unrelated sender is unaffected by that dismissal", () => {
    const id = store({
      from: { name: "Example SSO", address: "no-reply@example.com" },
      subject: "Your verification code",
    });
    repo.updateMessageSnippet(id, "Your verification code is 938271. It expires in 10 minutes.");
    repo.indexMessage(id);

    const row = repo.getMessageRow(id)!;
    expect(row.otp_code).toBe("938271");
    // A code in the middle of a sentence is worth showing, not worth a banner.
    expect(row.otp_confidence).toBe(OTP_MEDIUM);
  });

  test("a mail with no code stores none", () => {
    const id = store({
      from: { name: "Shop", address: "news@shop.example" },
      subject: "本周更新",
    });
    repo.updateMessageSnippet(id, "本周我们发布了 3 个新功能，订阅数已达 128,403。");
    repo.indexMessage(id);
    expect(repo.getMessageRow(id)?.otp_code).toBeNull();
  });
});

describe("stored codes and the medium threshold", () => {
  test("a labelled four-digit code is kept at medium confidence", () => {
    const id = store({
      from: { name: "Bank", address: "notice@bank.example" },
      subject: "安全校验",
    });
    repo.updateMessageSnippet(id, "您的安全校验码是「4092」，5 分钟内有效。");
    repo.indexMessage(id);

    const row = repo.getMessageRow(id)!;
    expect(row.otp_code).toBe("4092");
    expect(row.otp_confidence).toBe(OTP_MEDIUM);
  });
});

describe("a rules fix reaches codes already stored", () => {
  test("the old letters-only misread is re-read as the six-digit code", () => {
    const id = store({
      from: { name: "天机 TIANJI", address: "no-reply@tianjiyun.org" },
      subject: "【天机 TIANJI】注册验证码",
    });
    repo.saveMessageBody(id, {
      html: null,
      text:
        "您好：\n\n您正在进行注册账号，本次验证码为：178752\n\n" +
        "验证码有效期至 2026-12-23 22:25:16（北京时间），请尽快使用。\n" +
        "请勿将验证码泄露给他人。如非本人操作，请忽略本邮件。\n\n天机 TIANJI\n",
      headers: "",
    });
    // What the index pass stored for this mail before the rule was fixed.
    repo.setMessageOtp(
      id,
      "TIANJI",
      OTP_HIGH,
      repo.getMessageRow(id)!.otp_fingerprint!,
      null,
    );

    refreshStoredOtpCodes();

    const row = repo.getMessageRow(id)!;
    expect(row.otp_code).toBe("178752");
    expect(row.otp_source).toBe("rule");
  });
});

describe("a rules refresh tells rule hits from model answers", () => {
  const TIANJI = {
    from: { name: "天机 TIANJI", address: "no-reply@tianjiyun.org" },
    subject: "欢迎加入天机 TIANJI 会员",
  };
  const TIANJI_TEXT =
    "您的验证码渠道已升级。\n欢迎加入天机 TIANJI 会员。\n天机 TIANJI";

  function storeTianji(): number {
    const id = store(TIANJI);
    repo.saveMessageBody(id, { html: null, text: TIANJI_TEXT, headers: "" });
    return id;
  }

  test("a v1 letters-only false positive with no replacement is cleared", () => {
    const id = storeTianji();
    const fingerprint = repo.getMessageRow(id)!.otp_fingerprint!;
    // The old rule stored TIANJI; the current rules find no code at all.
    repo.setMessageOtp(id, "TIANJI", OTP_HIGH, fingerprint, null);

    repo.refreshMessageOtp(id);

    const row = repo.getMessageRow(id)!;
    expect(row.otp_code).toBeNull();
    expect(row.otp_source).toBeNull();
  });

  test("a code the v2 rules stored is cleared when they no longer accept it", () => {
    const id = storeTianji();
    const fingerprint = repo.getMessageRow(id)!.otp_fingerprint!;
    repo.setMessageOtp(id, "TIANJI", OTP_HIGH, fingerprint, "rule");

    repo.refreshMessageOtp(id);

    expect(repo.getMessageRow(id)?.otp_code).toBeNull();
  });

  test("a model code with no source marker is kept and marked as the model's", () => {
    const id = store({
      from: { name: "Welcome", address: "no-reply@example.com" },
      subject: "Welcome",
    });
    repo.saveMessageBody(id, {
      html: null,
      text: "Your verification code is ABCDEF and this message has many other words.",
      headers: "",
    });
    const fingerprint = repo.getMessageRow(id)!.otp_fingerprint!;
    // Neither v1 nor v2 rules find a code here; a model may have supplied it.
    repo.setMessageOtp(id, "ABCDEF", OTP_MEDIUM, fingerprint, null);

    repo.refreshMessageOtp(id);

    const row = repo.getMessageRow(id)!;
    expect(row.otp_code).toBe("ABCDEF");
    expect(row.otp_source).toBe("ai");
  });

  test("a code marked as the model's survives a rules pass", () => {
    const id = store({
      from: { name: "Welcome", address: "no-reply@example.com" },
      subject: "Welcome",
    });
    repo.saveMessageBody(id, {
      html: null,
      text: "Your verification code is ABCDEF and this message has many other words.",
      headers: "",
    });
    const fingerprint = repo.getMessageRow(id)!.otp_fingerprint!;
    repo.setMessageOtp(id, "ABCDEF", OTP_MEDIUM, fingerprint, "ai");

    repo.refreshMessageOtp(id);

    const row = repo.getMessageRow(id)!;
    expect(row.otp_code).toBe("ABCDEF");
    expect(row.otp_source).toBe("ai");
  });
});

describe("a code a model found", () => {
  test("survives the index passes that follow", () => {
    const id = store({
      from: { name: "Unknown Service", address: "no-reply@kopie.example" },
      subject: "Bestätigung erforderlich",
    });
    // Pretend the model answered for a mail the rules cannot read.
    const fingerprint = repo.getMessageRow(id)!.otp_fingerprint!;
    repo.setMessageOtp(id, "481207", OTP_MEDIUM, fingerprint, "ai");

    repo.indexMessage(id);
    expect(repo.getMessageRow(id)?.otp_code).toBe("481207");

    // The body arriving later must not wipe it either.
    repo.saveMessageBody(id, {
      html: "<p>Ihr Bestätigungscode lautet 481207.</p>",
      text: null,
      headers: "",
    });
    repo.indexMessage(id);
    const row = repo.getMessageRow(id)!;
    expect(row.otp_code).toBe("481207");
    // The body now lets the rules confirm the same code, so it is a rule hit
    // from this pass on; the model's answer was never lost.
    expect(row.otp_source).toBe("rule");
  });
});

describe("freshness follows the coded message", () => {
  test("a fresh reply does not make an old code look fresh", () => {
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
    const codeMail = store(
      {
        from: { name: "Login Service", address: "login@service.example" },
        subject: "登录验证码",
        messageId: "<login-code@service.example>",
      },
      old,
    );
    repo.updateMessageSnippet(codeMail, "您的验证码 615488，15 分钟内有效。");
    repo.indexMessage(codeMail);

    // A reply lands in the same conversation a minute ago.
    const reply = store(
      {
        from: { name: "Me", address: "code@example.com" },
        subject: "Re: 登录验证码",
        inReplyTo: "<login-code@service.example>",
      },
      new Date(Date.now() - 60_000),
    );
    repo.updateMessageSnippet(reply, "收到了，谢谢。");
    repo.indexMessage(reply);

    const threadId = repo.getMessageRow(reply)!.thread_id;
    expect(threadId).toBe(repo.getMessageRow(codeMail)!.thread_id);
    const { rows } = repo.listThreadRows({ view: "unified", limit: 50, offset: 0 });
    const row = rows.find((item) => item.id === threadId)!;

    expect(row.otp_code).toBe("615488");
    // The code's own date is the old one, so the UI can keep it off the list
    // even though the conversation itself just moved.
    expect(row.otp_date).toBe(old.toISOString());
    expect(row.last_date).not.toBe(row.otp_date);
  });
});

describe("when a model is worth asking", () => {
  test("mail that talks like a code qualifies even if the rules missed it", () => {
    expect(worthAiLookup("登录确认", "请使用验证码完成登录。")).toBe(true);
  });

  test("a short mail with a long token qualifies", () => {
    expect(worthAiLookup("Confirm", "Enter 839201 to continue.")).toBe(true);
  });

  test("an ordinary newsletter never does", () => {
    expect(worthAiLookup("Weekly digest", "We shipped 3 features and 12 fixes this week.")).toBe(
      false,
    );
    expect(
      worthAiLookup(
        "Weekly digest",
        `${"long body ".repeat(80)} 839201`,
      ),
    ).toBe(false);
  });
});
