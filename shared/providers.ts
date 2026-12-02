import type { ProviderId, ProviderPreset } from "./types.ts";

export const PROVIDERS: Record<ProviderId, ProviderPreset> = {
  gmail: {
    id: "gmail",
    name: "Gmail",
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    authLabel: "应用专用密码",
    help:
      "Gmail 不接受普通密码。请先在 Google 账号 → 安全性 中开启两步验证，再生成「应用专用密码」，把 16 位密码填到这里。",
    color: "#ea4335",
  },
  qq: {
    id: "qq",
    name: "QQ 邮箱",
    host: "imap.qq.com",
    port: 993,
    secure: true,
    authLabel: "授权码",
    help:
      "QQ 邮箱 → 设置 → 账号 → POP3/IMAP 服务，开启 IMAP 并生成「授权码」，用授权码代替登录密码。",
    color: "#12b7f5",
  },
  "163": {
    id: "163",
    name: "网易 163 邮箱",
    host: "imap.163.com",
    port: 993,
    secure: true,
    authLabel: "授权码",
    help:
      "163 邮箱 → 设置 → POP3/SMTP/IMAP，开启 IMAP 服务并生成「授权码」。首次使用可能还需要在网页端确认 IMAP 登录。",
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