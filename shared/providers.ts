import type {
  ProviderId,
  ProviderPreset,
  ServerSecurity,
  ServerSettings,
} from "./types.ts";

const NETEASE_AUTH_GUIDE =
  "https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac2a5feb28b66796d3b";

const OUTLOOK_OAUTH_DOC =
  "https://learn.microsoft.com/exchange/clients-and-mobile-in-exchange-online/authenticate-with-oauth";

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
    auth: "password",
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
  outlook: {
    id: "outlook",
    name: "Outlook",
    host: "outlook.office365.com",
    port: 993,
    secure: true,
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    smtpSecure: false,
    smtpStartTLS: true,
    auth: "oauth",
    authLabel: "Microsoft 登录",
    authHint: "使用 Microsoft 账号授权，不需要输入密码",
    help:
      "Outlook、Hotmail 和 Microsoft 365 邮箱统一通过 Microsoft 登录授权。个人账号与工作/学校账号使用同一个入口；如果管理员限制第三方邮件客户端，授权页会直接给出提示。",
    steps: [
      {
        text: "在弹出页面登录要添加的 Microsoft 账号",
        action: "打开登录页",
        url: "https://www.microsoft.com/link",
      },
      {
        text: "允许 Bun Mail 读取、整理和发送邮件",
        action: "权限说明",
        url: OUTLOOK_OAUTH_DOC,
      },
    ],
    color: "#0f6cbd",
  },
  icloud: {
    id: "icloud",
    name: "iCloud 邮箱",
    host: "imap.mail.me.com",
    port: 993,
    secure: true,
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    smtpSecure: false,
    smtpStartTLS: true,
    auth: "password",
    authLabel: "App 专用密码",
    authHint: "使用 Apple 账号的 App 专用密码，不是登录密码",
    help:
      "iCloud 邮箱需要先开启双重认证，再到 Apple 账号页面生成「App 专用密码」。如果邮箱里提示未启用邮件，请先在 iPhone/iPad 设置或 iCloud.com 中打开「iCloud 邮件」。",
    steps: [
      {
        text: "登录 Apple 账号，进入「登录与安全」",
        action: "打开 Apple 账号",
        url: "https://account.apple.com/account/manage",
      },
      {
        text: "生成 App 专用密码（形如 xxxx-xxxx-xxxx-xxxx）",
        action: "去生成",
        url: "https://account.apple.com/account/manage/section/security",
      },
    ],
    color: "#3693f3",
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
    auth: "password",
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
    name: "163 邮箱",
    host: "imap.163.com",
    port: 993,
    secure: true,
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    smtpSecure: true,
    auth: "password",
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
  imap: {
    id: "imap",
    name: "其他邮箱",
    host: "",
    port: 993,
    secure: true,
    smtpHost: "",
    smtpPort: 587,
    smtpSecure: false,
    smtpStartTLS: true,
    auth: "custom",
    authLabel: "密码或授权码",
    authHint: "手动填写 IMAP / SMTP 服务器",
    help:
      "填写邮箱服务商提供的 IMAP 和 SMTP 参数。用户名通常是完整邮箱地址；如果服务商要求应用专用密码或授权码，请填在密码栏。不确定时，先在服务商帮助中心搜索「IMAP 设置」。",
    steps: [],
    color: "#8e8e93",
  },
};

// Explicit order: object keys that look like integers (e.g. "163") are
// enumerated first by JavaScript, which is not the order we want in the UI.
export const PROVIDER_ORDER: ProviderId[] = [
  "gmail",
  "outlook",
  "icloud",
  "qq",
  "163",
  "imap",
];

export function providerPreset(id: ProviderId): ProviderPreset {
  const preset = PROVIDERS[id];
  if (!preset) throw new Error(`unknown provider: ${id}`);
  return preset;
}

export function isOAuthProvider(id: ProviderId): boolean {
  return PROVIDERS[id]?.auth === "oauth";
}

export function isCustomProvider(id: ProviderId): boolean {
  return PROVIDERS[id]?.auth === "custom";
}

export function detectProvider(email: string): ProviderId | null {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  if (!domain) return null;
  if (domain === "gmail.com" || domain === "googlemail.com") return "gmail";
  if (
    domain === "outlook.com" ||
    domain === "outlook.cn" ||
    domain === "hotmail.com" ||
    domain === "hotmail.co.uk" ||
    domain === "live.com" ||
    domain === "live.cn" ||
    domain === "msn.com" ||
    domain === "passport.com"
  ) {
    return "outlook";
  }
  if (domain === "icloud.com" || domain === "me.com" || domain === "mac.com") {
    return "icloud";
  }
  if (domain === "qq.com" || domain === "foxmail.com") return "qq";
  if (domain === "163.com" || domain === "126.com" || domain === "yeah.net") return "163";
  // Any other domain can still be added through the manual IMAP provider;
  // selecting it keeps the form honest instead of silently mislabeling it.
  return "imap";
}

/** Defaults used by the add-account sheet when the user picks a security mode. */
export function defaultImapPort(security: ServerSecurity): number {
  return security === "tls" ? 993 : 143;
}

export function defaultSmtpPort(security: ServerSecurity): number {
  if (security === "tls") return 465;
  if (security === "starttls") return 587;
  return 25;
}

export class ServerSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerSettingsError";
  }
}

const HOST_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function normalizeHost(value: unknown, label: string): string {
  const host = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!host) throw new ServerSettingsError(`请填写${label}`);
  if (host.includes("://") || host.includes("/") || host.includes("@")) {
    throw new ServerSettingsError(`${label}只填写主机名，不要带协议或路径`);
  }
  if (!HOST_PATTERN.test(host) && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    throw new ServerSettingsError(`${label}格式不正确`);
  }
  return host;
}

function normalizePort(value: unknown, label: string): number {
  const port = typeof value === "string" ? Number(value.trim()) : value;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ServerSettingsError(`${label}请填 1–65535 之间的端口`);
  }
  return port;
}

function normalizeSecurity(value: unknown, label: string): ServerSecurity {
  if (value === "tls" || value === "starttls" || value === "none") return value;
  throw new ServerSettingsError(`${label}的加密方式无效`);
}

/**
 * Validate the raw custom-server form payload. Throws a user-facing Chinese
 * message so the same validation can back both the API and the form.
 */
export function normalizeCustomServers(input: unknown, email: string): ServerSettings {
  const value = (input ?? {}) as Record<string, unknown>;
  const imapHost = normalizeHost(value.imapHost, "收信服务器");
  const imapPort = normalizePort(value.imapPort, "收信端口");
  const imapSecurity = normalizeSecurity(value.imapSecurity, "收信服务器");
  const smtpHost = normalizeHost(value.smtpHost, "发信服务器");
  const smtpPort = normalizePort(value.smtpPort, "发信端口");
  const smtpSecurity = normalizeSecurity(value.smtpSecurity, "发信服务器");
  const username =
    typeof value.username === "string" ? value.username.trim() : "";
  if (username.length > 320) {
    throw new ServerSettingsError("用户名过长");
  }
  const user = username || email;
  return {
    imapHost,
    imapPort,
    imapSecure: imapSecurity === "tls",
    imapStartTLS: imapSecurity === "starttls",
    imapUser: user,
    smtpHost,
    smtpPort,
    smtpSecure: smtpSecurity === "tls",
    smtpStartTLS: smtpSecurity === "starttls",
    smtpUser: user,
  };
}

/** Settings persisted for a custom account, read back from `servers_json`. */
export function parseServerSettings(value: string | null | undefined): ServerSettings | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<ServerSettings>;
    if (
      typeof parsed.imapHost !== "string" ||
      typeof parsed.imapPort !== "number" ||
      typeof parsed.smtpHost !== "string" ||
      typeof parsed.smtpPort !== "number" ||
      typeof parsed.imapSecure !== "boolean" ||
      typeof parsed.smtpSecure !== "boolean"
    ) {
      return null;
    }
    return {
      imapHost: parsed.imapHost,
      imapPort: parsed.imapPort,
      imapSecure: parsed.imapSecure,
      imapStartTLS: Boolean(parsed.imapStartTLS),
      imapUser: typeof parsed.imapUser === "string" ? parsed.imapUser : undefined,
      smtpHost: parsed.smtpHost,
      smtpPort: parsed.smtpPort,
      smtpSecure: parsed.smtpSecure,
      smtpStartTLS: Boolean(parsed.smtpStartTLS),
      smtpUser: typeof parsed.smtpUser === "string" ? parsed.smtpUser : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * The effective endpoints for an account. Presets are authoritative for their
 * own provider; only custom accounts carry user-supplied servers.
 */
export function resolveServers(
  provider: ProviderId,
  email: string,
  custom?: ServerSettings | null,
): ServerSettings {
  if (isCustomProvider(provider)) {
    if (!custom) throw new ServerSettingsError("请填写收信和发信服务器");
    return {
      ...custom,
      imapUser: custom.imapUser || email,
      smtpUser: custom.smtpUser || email,
    };
  }
  const preset = providerPreset(provider);
  return {
    imapHost: preset.host,
    imapPort: preset.port,
    imapSecure: preset.secure,
    imapStartTLS: false,
    imapUser: email,
    smtpHost: preset.smtpHost,
    smtpPort: preset.smtpPort,
    smtpSecure: preset.smtpSecure,
    smtpStartTLS: Boolean(preset.smtpStartTLS),
    smtpUser: email,
  };
}

/** Resolve the servers stored on an account row (custom providers only). */
export function resolveAccountServers(account: {
  provider: string;
  email: string;
  servers_json?: string | null;
}): ServerSettings {
  return resolveServers(
    account.provider as ProviderId,
    account.email,
    parseServerSettings(account.servers_json),
  );
}