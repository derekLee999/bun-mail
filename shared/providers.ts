import type { ErrorParams } from "./errors.ts";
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
    name: "providers.gmail.name",
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpSecure: true,
    auth: "password",
    authLabel: "providers.gmail.authLabel",
    authHint: "providers.gmail.authHint",
    help: "providers.gmail.help",
    steps: [
      {
        text: "providers.gmail.steps.0.text",
        action: "providers.gmail.steps.0.action",
        url: "https://myaccount.google.com/security",
      },
      {
        text: "providers.gmail.steps.1.text",
        action: "providers.gmail.steps.1.action",
        url: "https://myaccount.google.com/apppasswords",
      },
    ],
    color: "#ea4335",
  },
  outlook: {
    id: "outlook",
    name: "providers.outlook.name",
    host: "outlook.office365.com",
    port: 993,
    secure: true,
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    smtpSecure: false,
    smtpStartTLS: true,
    auth: "oauth",
    authLabel: "providers.outlook.authLabel",
    authHint: "providers.outlook.authHint",
    help: "providers.outlook.help",
    steps: [
      {
        text: "providers.outlook.steps.0.text",
        action: "providers.outlook.steps.0.action",
        url: "https://www.microsoft.com/link",
      },
      {
        text: "providers.outlook.steps.1.text",
        action: "providers.outlook.steps.1.action",
        url: OUTLOOK_OAUTH_DOC,
      },
    ],
    color: "#0f6cbd",
  },
  icloud: {
    id: "icloud",
    name: "providers.icloud.name",
    host: "imap.mail.me.com",
    port: 993,
    secure: true,
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    smtpSecure: false,
    smtpStartTLS: true,
    auth: "password",
    authLabel: "providers.icloud.authLabel",
    authHint: "providers.icloud.authHint",
    help: "providers.icloud.help",
    steps: [
      {
        text: "providers.icloud.steps.0.text",
        action: "providers.icloud.steps.0.action",
        url: "https://account.apple.com/account/manage",
      },
      {
        text: "providers.icloud.steps.1.text",
        action: "providers.icloud.steps.1.action",
        url: "https://account.apple.com/account/manage/section/security",
      },
    ],
    color: "#3693f3",
  },
  qq: {
    id: "qq",
    name: "providers.qq.name",
    host: "imap.qq.com",
    port: 993,
    secure: true,
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    smtpSecure: true,
    auth: "password",
    authLabel: "providers.qq.authLabel",
    authHint: "providers.qq.authHint",
    help: "providers.qq.help",
    steps: [
      {
        text: "providers.qq.steps.0.text",
        action: "providers.qq.steps.0.action",
        url: "https://mail.qq.com/",
      },
      {
        text: "providers.qq.steps.1.text",
        action: "providers.qq.steps.1.action",
        url: "https://help.mail.qq.com/detail/108/1087/",
      },
    ],
    color: "#12b7f5",
  },
  "163": {
    id: "163",
    name: "providers.163.name",
    host: "imap.163.com",
    port: 993,
    secure: true,
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    smtpSecure: true,
    auth: "password",
    authLabel: "providers.163.authLabel",
    authHint: "providers.163.authHint",
    help: "providers.163.help",
    steps: [
      {
        text: "providers.163.steps.0.text",
        action: "providers.163.steps.0.action",
        url: "https://mail.163.com/",
      },
      {
        text: "providers.163.steps.1.text",
        action: "providers.163.steps.1.action",
        url: NETEASE_AUTH_GUIDE,
      },
    ],
    color: "#d93a3a",
  },
  imap: {
    id: "imap",
    name: "providers.imap.name",
    host: "",
    port: 993,
    secure: true,
    smtpHost: "",
    smtpPort: 587,
    smtpSecure: true,
    smtpStartTLS: true,
    auth: "custom",
    authLabel: "providers.imap.authLabel",
    authHint: "providers.imap.authHint",
    help: "providers.imap.help",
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

/** Form field a custom-server problem belongs to. */
export type ServerField =
  | "imapHost"
  | "imapPort"
  | "imapSecurity"
  | "smtpHost"
  | "smtpPort"
  | "smtpSecurity";

/** Carries a code the UI renders through `errors.<code>`. */
export class ServerSettingsError extends Error {
  constructor(
    readonly code: string,
    readonly params?: ErrorParams,
  ) {
    super(code);
    this.name = "ServerSettingsError";
  }
}

/** The field name itself is translated by the UI, hence the `@` key param. */
function fieldParam(field: ServerField): ErrorParams {
  return { field: `@providers.fields.${field}` };
}

const HOST_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function normalizeHost(value: unknown, field: ServerField): string {
  const host = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!host) throw new ServerSettingsError("server.host_missing", fieldParam(field));
  if (host.includes("://") || host.includes("/") || host.includes("@")) {
    throw new ServerSettingsError("server.host_not_hostname", fieldParam(field));
  }
  if (!HOST_PATTERN.test(host) && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    throw new ServerSettingsError("server.host_invalid", fieldParam(field));
  }
  return host;
}

function normalizePort(value: unknown, field: ServerField): number {
  const port = typeof value === "string" ? Number(value.trim()) : value;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ServerSettingsError("server.port_invalid", fieldParam(field));
  }
  return port;
}

function normalizeSecurity(value: unknown, field: ServerField): ServerSecurity {
  if (value === "tls" || value === "starttls" || value === "none") return value;
  throw new ServerSettingsError("server.security_invalid", fieldParam(field));
}

/**
 * Validate the raw custom-server form payload. Throws a `ServerSettingsError`
 * carrying a code, so the same validation can back both the API and the form.
 */
export function normalizeCustomServers(input: unknown, email: string): ServerSettings {
  const value = (input ?? {}) as Record<string, unknown>;
  const imapHost = normalizeHost(value.imapHost, "imapHost");
  const imapPort = normalizePort(value.imapPort, "imapPort");
  const imapSecurity = normalizeSecurity(value.imapSecurity, "imapSecurity");
  const smtpHost = normalizeHost(value.smtpHost, "smtpHost");
  const smtpPort = normalizePort(value.smtpPort, "smtpPort");
  const smtpSecurity = normalizeSecurity(value.smtpSecurity, "smtpSecurity");
  const username =
    typeof value.username === "string" ? value.username.trim() : "";
  if (username.length > 320) {
    throw new ServerSettingsError("server.username_too_long");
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
    if (!custom) throw new ServerSettingsError("server.settings_missing");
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