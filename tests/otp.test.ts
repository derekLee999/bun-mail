import { describe, expect, test } from "bun:test";
import {
  OTP_HIGH,
  OTP_MEDIUM,
  detectOtp,
  htmlToText,
  isOtpFresh,
  looksLikeOtpMail,
  otpFingerprint,
  OTP_FRESH_MS,
} from "../shared/otp.ts";

/** The two real mails that motivated this feature (2026-12-13). */
const GRAVATAR = {
  subject: "KKAGLQ is your Gravatar code",
  html: `<div style="padding:40px">
    <h1>Verify your email to continue</h1>
    <p>Your one time code is below.</p>
    <div style="font-size:32px;letter-spacing:12px">K K A G L Q</div>
    <p>If you did not request this email, please ignore it. For security reasons, this code will expire in 5 minutes.</p>
    <p>Please do not reply to this automated message.</p>
  </div>`,
};

const STEAM = {
  subject: "您的 Steam 帐户：来自新网页或移动设备的访问",
  html: `<div>
    <p>mygirlcomeon,</p>
    <p>看起来您正在尝试使用新设备登录。此处是您访问帐户所需的 Steam 令牌验证码：</p>
    <div><div>请求来自</div><div>香港</div><div style="font-size:40px;color:#66c0f4">35VWX</div></div>
  </div>`,
};

describe("detectOtp", () => {
  test("finds the Gravatar code that is letters only and spaced out", () => {
    const result = detectOtp(GRAVATAR);
    expect(result?.code).toBe("KKAGLQ");
    expect(result?.confidence).toBe(OTP_HIGH);
  });

  test("finds the Steam token code in a Chinese mail", () => {
    const result = detectOtp(STEAM);
    expect(result?.code).toBe("35VWX");
    expect(result?.confidence).toBe(OTP_HIGH);
  });

  test("reads a plain-text body too", () => {
    const result = detectOtp({
      subject: "Your verification code",
      text: "Your verification code is 938271. It expires in 10 minutes.",
    });
    expect(result?.code).toBe("938271");
  });

  test("takes the Chinese subject code with the trailing sentence", () => {
    const result = detectOtp({
      subject: "【美团】验证码 482913，5分钟内有效",
      text: "您正在登录美团，验证码 482913，5分钟内有效。请勿泄露给他人。",
    });
    expect(result?.code).toBe("482913");
  });

  test("keeps the code when the sentence also carries a phone number", () => {
    const result = detectOtp({
      subject: "验证码",
      text: "验证码 630581，客服电话 400-820-8820，如有疑问请致电。",
    });
    expect(result?.code).toBe("630581");
  });

  test("handles grouped digits and full-width digits", () => {
    expect(detectOtp({ subject: "验证码通知", text: "您的验证码 123 456 用于本次登录。" })?.code).toBe(
      "123456",
    );
    expect(detectOtp({ subject: "登录确认", text: "验证码：７２４９１８，10分钟内有效。" })?.code).toBe(
      "724918",
    );
  });

  test("accepts mixed codes with a prefix and leading zeroes", () => {
    expect(
      detectOtp({ subject: "One-time passcode", text: "Your one-time passcode is G-739104." })?.code,
    ).toBe("G-739104");
    expect(
      detectOtp({ subject: "Your one-time passcode", text: "Your one-time passcode is 007431." })?.code,
    ).toBe("007431");
  });

  test("refuses order, shipping and amount numbers", () => {
    expect(
      detectOtp({ subject: "您的订单已发货", text: "订单号 204879163 已发货，运单号 7712908341。" }),
    ).toBeNull();
    expect(
      detectOtp({
        subject: "Your package is on its way",
        text: "Tracking number 9400111899223197428490 arrives Thursday. Order total $42.19.",
      }),
    ).toBeNull();
    expect(
      detectOtp({ subject: "账单：本月消费明细", text: "本期账单余额 12,480.52 元，最低还款 1,248.05 元。" }),
    ).toBeNull();
  });

  test("refuses a mail that only mentions codes", () => {
    expect(
      detectOtp({
        subject: "验证码相关说明",
        text: "很多用户反馈收不到验证码，请检查垃圾邮件。客服 400 882 0256，优惠码 SAVE2026。",
      }),
    ).toBeNull();
    expect(
      detectOtp({
        subject: "Re: verification code not arriving",
        text: "Thanks for reaching out. Your ticket is 561029 and we will reply within 24 hours.",
      }),
    ).toBeNull();
  });

  test("gives up when two codes look equally likely", () => {
    expect(
      detectOtp({ subject: "验证码", text: "登录验证码 123456，支付验证码 654321，请分别使用。" }),
    ).toBeNull();
  });
});

describe("invisible characters", () => {
  test("a zero-width space inside a code does not split it", () => {
    const result = detectOtp({
      subject: "KKAGLQ is your Gravatar code",
      text: "Your one time code is below. KK\u200bAGLQ",
    });
    expect(result?.code).toBe("KKAGLQ");
  });
});

describe("htmlToText", () => {
  test("keeps the line a code stands on", () => {
    const text = htmlToText("<p>code:</p><div>482913</div><p>expires soon</p>");
    expect(text.split("\n")).toContain("482913");
  });

  test("drops styles and scripts", () => {
    const text = htmlToText("<style>p{color:red}</style><p>hi</p><script>1</script>");
    expect(text).toBe("hi");
  });
});

describe("looksLikeOtpMail", () => {
  test("sees the wording in both languages", () => {
    expect(looksLikeOtpMail("登录", "您的验证码是 123456")).toBe(true);
    expect(looksLikeOtpMail("Hi", "Your verification code is 123456")).toBe(true);
    expect(looksLikeOtpMail("Weekly digest", "Three new features shipped")).toBe(false);
  });
});

describe("isOtpFresh", () => {
  const now = Date.parse("2026-12-13T12:00:00Z");

  test("keeps codes from the last hour", () => {
    expect(isOtpFresh("2026-12-13T11:30:00Z", now)).toBe(true);
    expect(isOtpFresh(new Date(now - OTP_FRESH_MS + 1000).toISOString(), now)).toBe(true);
  });

  test("drops older ones and survives bad input", () => {
    expect(isOtpFresh("2026-12-13T09:00:00Z", now)).toBe(false);
    expect(isOtpFresh(null, now)).toBe(false);
    expect(isOtpFresh("not a date", now)).toBe(false);
  });
});

describe("otpFingerprint", () => {
  test("matches the next mail from the same sender even though the code changed", () => {
    expect(otpFingerprint("donotreply@gravatar.com", "KKAGLQ is your Gravatar code")).toBe(
      otpFingerprint("DONOTREPLY@gravatar.com", "QWERTY is your Gravatar code"),
    );
  });

  test("keeps unrelated mails apart", () => {
    expect(otpFingerprint("a@example.com", "验证码")).not.toBe(
      otpFingerprint("b@example.com", "验证码"),
    );
  });

  test("ignores reply prefixes", () => {
    expect(otpFingerprint("a@example.com", "Re: Fwd: your code")).toBe(
      otpFingerprint("a@example.com", "your code"),
    );
  });
});

describe("confidence ladder", () => {
  test("a bare number in a code-less mail never reaches the list", () => {
    const result = detectOtp({ subject: "Meeting", text: "Room 3-201 at 14:30, dial 815224." });
    expect(result).toBeNull();
  });

  test("a labelled 4-digit code still clears the list threshold", () => {
    const result = detectOtp({ subject: "安全校验", text: "您的安全校验码是「4092」，5 分钟内有效。" });
    expect(result?.code).toBe("4092");
    expect(result?.confidence).toBeGreaterThanOrEqual(OTP_MEDIUM);
  });
});

describe("look-alikes found in a real mailbox", () => {
  test("a release notification's repo slug is not a code", () => {
    const result = detectOtp({
      subject: "[acme/widget] Release v0.5.1 - Widget v0.5.1",
      text:
        "## What's Changed * Let the Docker image build again by @someone in " +
        "https://github.com/acme/widget/pull/494 * Reduce UI frame cost by @someone in " +
        "https://github.com/acme/widget/pull/499 * Reclaim GPU memory in the tray view",
    });
    expect(result).toBeNull();
  });

  test("a package name next to the word 'code' is not a code", () => {
    const result = detectOtp({
      subject: "Introducing Framework v4.48.0",
      text:
        "Hi there, Framework v4.48.0 is out. It brings new capabilities to serverless.yml, " +
        "and every download is verifiable. There is no cache code of your own to keep. " +
        "Kafka queue mode, several pollers per broker, and a local import helper named boto3 shim.",
    });
    expect(result).toBeNull();
  });

  test("'otp' inside TOTP does not make a release note a code mail", () => {
    const result = detectOtp({
      subject: "[acme/app] Release v0.4.65 - App v0.4.65",
      text:
        "## 新功能 - 可以添加 ADB 主机；终端运行 adb shell。 - SSH 和 RDP 主机可以保存 TOTP 密钥，" +
        "并把动态码自动追加到密码后，用于要求「密码 + 验证码」一起提交的服务器。 " +
        "## 改进 - ADB 主机改用手机图标。 ## 修复 - SFTP 上传时保留目标原有权限。",
    });
    expect(result).toBeNull();
  });

  test("a lowercase code still works when it sits right behind the keyword", () => {
    const result = detectOtp({
      subject: "Confirm your sign-in",
      text: "Your confirmation code is a1b2c3.",
    });
    expect(result?.code).toBe("a1b2c3");
  });

  test("a keyword hundreds of characters away does not qualify a number", () => {
    const filler = "这一段是月度统计的正文说明，与任何校验无关。".repeat(20);
    const result = detectOtp({
      subject: "Monthly report",
      text: `${filler} 总计 482913 次请求。${filler} 以上是验证码相关的统计说明。`,
    });
    expect(result).toBeNull();
  });
});

describe("shapes a real mailbox threw at it", () => {
  test("a date next to the code does not make the mail ambiguous", () => {
    const result = detectOtp({
      subject: "登录邮箱变更-验证码",
      text:
        "感谢使用，您正在进行身份验证，您的验证码是：496814（10分钟内有效），请勿向任何人提供此验证码。" +
        "发送时间 2025-12-16 16:08:29 UTC+08:00 登录邮箱变更-验证码",
    });
    expect(result?.code).toBe("496814");
  });

  test("a copyright year range is not a code", () => {
    const result = detectOtp({
      subject: "验证码",
      text: "您的验证码是392666，工作人员不会索取。© Example 2009-2025 All Rights Reserved 联系 4008013260",
    });
    expect(result?.code).toBe("392666");
  });

  test("the label before a number decides which one is the code", () => {
    const result = detectOtp({
      subject: "Example Confirmation Code",
      text:
        "You will need this Confirmation Code to start your service: - Order ID: 01-15393-90282 " +
        "- Confirmation Code: 16570080788 - plan $2.50/Mo",
    });
    expect(result?.code).toBe("16570080788");
  });

  test("a host name in the subject is not a code", () => {
    const result = detectOtp({
      subject: "示例 web01.mail.example.com邮箱验证码",
      text: "您的验证码是：150143，请在 5 分钟内进行验证。",
    });
    expect(result?.code).toBe("150143");
  });

  test("the brand in the subject loses to the number in the body", () => {
    const result = detectOtp({
      subject: "Your ACMEBRAND security code is 886904",
      text: "Your ACMEBRAND security code is: 886904. This code will expire in 30 minutes.",
    });
    expect(result?.code).toBe("886904");
  });

  test("a Latin brand beside its Chinese name is not a letters code", () => {
    const result = detectOtp({
      subject: "【天机 TIANJI】注册验证码",
      text:
        "您好：\n\n您正在进行注册账号，本次验证码为：178752\n\n" +
        "验证码有效期至 2026-12-23 22:25:16（北京时间），请尽快使用。\n" +
        "请勿将验证码泄露给他人。如非本人操作，请忽略本邮件。\n\n天机 TIANJI\n",
      fromAddress: "no-reply@tianjiyun.org",
    });
    expect(result?.code).toBe("178752");
  });

  test("a labelled letters-only code keeps its alone credit", () => {
    const result = detectOtp({
      subject: "Your verification code",
      text: "Your verification code:\nABCDEF\nUse it within 10 minutes.",
      fromAddress: "no-reply@example.com",
    });
    expect(result?.code).toBe("ABCDEF");
  });

  test("a letters-only code in typographic quotes is still read", () => {
    const result = detectOtp({
      subject: "Your verification code",
      text: "Your verification code:\n“ABCDEF”\nUse it within 10 minutes.",
      fromAddress: "no-reply@example.com",
    });
    expect(result?.code).toBe("ABCDEF");
  });

  test("a ten-digit code right behind the wording still counts", () => {
    const result = detectOtp({
      subject: "9848281854 是你的 Example 验证码",
      text: "或在应用中使用此验证码： 9848281854 如果你并未请求获取登录链接，可以忽略这条消息。",
    });
    expect(result?.code).toBe("9848281854");
  });

  test("a hyphenated code with short halves is one token", () => {
    const result = detectOtp({
      subject: "I5R-1CC confirmation code",
      text: "Please use the code below to validate your email address. I5R-1CC",
    });
    expect(result?.code).toBe("I5R-1CC");
  });

  test("an address in a signature is not a code", () => {
    const result = detectOtp({
      subject: "安全提醒",
      text: "您的账号在 sample.user@example.com 上添加了身份验证器，若非本人操作请立即修改密码。",
    });
    expect(result).toBeNull();
  });
});
