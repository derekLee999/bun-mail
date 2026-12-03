import { KEYCHAIN_SERVICE } from "../config.ts";

// Credentials never touch SQLite. They live in the macOS login keychain under
// a service name owned by this app, keyed by the account email.
async function runSecurity(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["security", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

export async function savePassword(email: string, password: string): Promise<void> {
  const result = await runSecurity([
    "add-generic-password",
    "-s",
    KEYCHAIN_SERVICE,
    "-a",
    email,
    "-w",
    password,
    "-U",
  ]);
  if (result.code !== 0) {
    throw new Error(`无法写入钥匙串: ${result.stderr.trim() || result.code}`);
  }
}

export async function getPassword(email: string): Promise<string> {
  const result = await runSecurity([
    "find-generic-password",
    "-s",
    KEYCHAIN_SERVICE,
    "-a",
    email,
    "-w",
  ]);
  if (result.code !== 0) {
    throw new Error(`钥匙串里找不到 ${email} 的密码`);
  }
  return result.stdout.replace(/\n$/, "");
}

export async function deletePassword(email: string): Promise<void> {
  await runSecurity(["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", email]);
}

// OAuth providers never store a password. Access/refresh tokens live under a
// separate keychain account so both credential kinds can coexist while an
// account switches authentication methods.
const OAUTH_ACCOUNT_PREFIX = "oauth:";

export interface OAuthTokenRecord {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  scope?: string;
  tokenType?: string;
}

function oauthAccount(email: string): string {
  return `${OAUTH_ACCOUNT_PREFIX}${email}`;
}

export async function saveOAuthTokens(
  email: string,
  tokens: OAuthTokenRecord,
): Promise<void> {
  const result = await runSecurity([
    "add-generic-password",
    "-s",
    KEYCHAIN_SERVICE,
    "-a",
    oauthAccount(email),
    "-w",
    JSON.stringify(tokens),
    "-U",
  ]);
  if (result.code !== 0) {
    throw new Error(`无法把登录令牌写入钥匙串: ${result.stderr.trim() || result.code}`);
  }
}

export async function getOAuthTokens(email: string): Promise<OAuthTokenRecord | null> {
  const result = await runSecurity([
    "find-generic-password",
    "-s",
    KEYCHAIN_SERVICE,
    "-a",
    oauthAccount(email),
    "-w",
  ]);
  if (result.code !== 0) return null;
  try {
    const parsed = JSON.parse(result.stdout.replace(/\n$/, "")) as Partial<OAuthTokenRecord>;
    if (
      typeof parsed.accessToken !== "string" ||
      typeof parsed.refreshToken !== "string" ||
      typeof parsed.expiresAt !== "number"
    ) {
      return null;
    }
    return {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      expiresAt: parsed.expiresAt,
      scope: typeof parsed.scope === "string" ? parsed.scope : undefined,
      tokenType: typeof parsed.tokenType === "string" ? parsed.tokenType : undefined,
    };
  } catch {
    return null;
  }
}

export async function deleteOAuthTokens(email: string): Promise<void> {
  await runSecurity([
    "delete-generic-password",
    "-s",
    KEYCHAIN_SERVICE,
    "-a",
    oauthAccount(email),
  ]);
}