import type { ProviderId, ProviderPreset } from "./types.ts";

const NETEASE_AUTH_GUIDE =
  "https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac2a5feb28b66796d3b";

export const PROVIDERS: Record<ProviderId, ProviderPreset> = {
  gmail: {
    id: "gmail",
    name: "Gmail",
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpSecure: true,
    authLabel: "应用专用密码",
    authHint: "使用应用专用密码，而非 Google 账号密码",
    help:
      "Gmail 不接受普通密码。请先在 Google 账号 → 安全性 中开启两步验证，再生成「应用专用密码」，把 16 位密码填到这里。",
    steps: [
      {
        text: "在 Google 账号中开启两步验证",
        action: "打开设置",
        url: "https://myaccount.google.com/security",
      },
      {
        text: "生成 16 位应用专用密码",
        action: "去生成",
        url: "https://myaccount.google.com/apppasswords",
      },
    ],
    color: "#ea4335",
  },
  qq: {
    id: "qq",
    name: "QQ 邮箱",
    host: "imap.qq.com",
    port: 993,
    secure: true,
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    smtpSecure: true,
    authLabel: "授权码",
    authHint: "使用授权码，不是 QQ 登录密码",
    help:
      "QQ 邮箱 → 设置 → 账号与安全 → POP3/IMAP 服务，开启 IMAP 并生成「授权码」，用授权码代替登录密码。授权码由 16 位字母组成，忘记后可重新生成。",
    steps: [
      {
        text: "在 QQ 邮箱设置中开启 IMAP/SMTP 服务",
        action: "打开设置",
        url: "https://mail.qq.com/",
      },
      {
        text: "按提示发送短信，生成 16 位授权码",
        action: "去生成",
        url: "https://help.mail.qq.com/detail/108/1087/",
      },
    ],
    color: "#12b7f5",
  },
  "163": {
    id: "163",
    name: "网易 163 邮箱",
    host: "imap.163.com",
    port: 993,
    secure: true,
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    smtpSecure: true,
    authLabel: "授权码",
    authHint: "使用授权码，不是邮箱登录密码",
    help:
      "163 邮箱 → 设置 → POP3/SMTP/IMAP，开启 IMAP 服务并生成「授权码」。首次使用可能还需要在网页端确认 IMAP 登录，授权码只在生成时显示一次。",
    steps: [
      {
        text: "在 163 邮箱设置中开启 IMAP/SMTP 服务",
        action: "打开设置",
        url: "https://mail.163.com/",
      },
      {
        text: "扫码验证后生成客户端授权码",
        action: "去生成",
        url: NETEASE_AUTH_GUIDE,
      },
    ],
    color: "#d93a3a",
  },
};

// Explicit order: object keys that look like integers (e.g. "163") are
// enumerated first by JavaScript, which is not the order we want in the UI.
export const PROVIDER_ORDER: ProviderId[] = ["gmail", "qq", "163"];

export function providerPreset(id: ProviderId): ProviderPreset {
  const preset = PROVIDERS[id];
  if (!preset) throw new Error(`unknown provider: ${id}`);
  return preset;
}

export function detectProvider(email: string): ProviderId | null {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  if (domain === "gmail.com" || domain === "googlemail.com") return "gmail";
  if (domain === "qq.com" || domain === "foxmail.com") return "qq";
  if (domain === "163.com" || domain === "126.com" || domain === "yeah.net") return "163";
  return null;
}