// Microsoft identity platform device-code sign-in for Outlook / Hotmail /
// Microsoft 365 mailboxes. IMAP and SMTP authenticate with the resulting
// access token (XOAUTH2); refresh tokens stay in the macOS Keychain.
//
// A public client id is required. It is read from BUN_MAIL_MS_CLIENT_ID when
// set, otherwise from the app's kv store (editable under Settings → Account
// sign-in). The repo intentionally ships no client id: the app registration
// belongs to whoever distributes the build.

import type { ErrorParams } from "../../shared/errors.ts";
import { kvGet, kvSet } from "../db/repo.ts";
import { AppError } from "../errors.ts";
import {
  deleteOAuthTokens,
  getOAuthTokens,
  saveOAuthTokens,
  type OAuthTokenRecord,
} from "./keychain.ts";

const DEVICE_CODE_URL =
  "https://login.microsoftonline.com/common/oauth2/v2.0/devicecode";
const TOKEN_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const CLIENT_ID_KEY = "oauth.microsoft.clientId";
const CLIENT_ID_ENV = "BUN_MAIL_MS_CLIENT_ID";
const GUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HTTP_TIMEOUT_MS = 20_000;
const REFRESH_MARGIN_MS = 2 * 60_000;

// A few Entra codes are common enough that showing the raw AADSTS text would
// hide the actual fix (wrong client id, missing public-client flow, admin
// consent). Everything else keeps Microsoft's own detail.
const AADSTS_CODES: Record<string, string> = {
  AADSTS50059: "microsoft.aadsts50059",
  AADSTS700016: "microsoft.aadsts700016",
  AADSTS65001: "microsoft.aadsts65001",
  AADSTS90094: "microsoft.aadsts90094",
  AADSTS50020: "microsoft.aadsts50020",
  AADSTS50194: "microsoft.aadsts50194",
  AADSTS70002: "microsoft.aadsts70002",
  AADSTS7000218: "microsoft.aadsts7000218",
  AADSTS70011: "microsoft.aadsts70011",
};

// IMAP.AccessAsUser.All lets the app read mail; SMTP.Send lets it send.
// offline_access is what gives us a refresh token.
export const MICROSOFT_SCOPES = [
  "offline_access",
  "openid",
  "profile",
  "email",
  "https://outlook.office.com/IMAP.AccessAsUser.All",
  "https://outlook.office.com/SMTP.Send",
].join(" ");

/**
 * `code` is the key the UI phrases; `kind` is the OAuth protocol error
 * (`authorization_pending`, `invalid_grant`, `network`, …) the flow logic
 * branches on, so it is never shown to the user.
 */
export class MicrosoftOAuthError extends AppError {
  constructor(
    code: string,
    params?: ErrorParams,
    readonly kind?: string,
  ) {
    super(code, params, 400);
    this.name = "MicrosoftOAuthError";
  }
}

/** The stored grant is no longer usable; the account must sign in again. */
export class MicrosoftReauthRequiredError extends MicrosoftOAuthError {
  constructor(code = "microsoft.login_expired") {
    super(code, undefined, "reauth_required");
    this.name = "MicrosoftReauthRequiredError";
  }
}

export interface MicrosoftDeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
  message?: string;
}

export interface MicrosoftIdentity {
  email: string;
  name?: string;
}

interface TokenEndpointResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  id_token?: string;
  error?: string;
  error_description?: string;
}

export function isValidClientId(value: string): boolean {
  return GUID_PATTERN.test(value.trim());
}

export function getMicrosoftClientId(): string {
  const fromEnv = (process.env[CLIENT_ID_ENV] ?? "").trim();
  if (fromEnv) return fromEnv;
  const stored = (kvGet(CLIENT_ID_KEY) ?? "").trim();
  return isValidClientId(stored) ? stored : "";
}

export function getMicrosoftOAuthConfig(): { configured: boolean; clientId: string } {
  const clientId = getMicrosoftClientId();
  return { configured: Boolean(clientId), clientId };
}

export function setMicrosoftClientId(value: string): { configured: boolean; clientId: string } {
  const clientId = value.trim();
  if (!clientId) {
    kvSet(CLIENT_ID_KEY, "");
    return getMicrosoftOAuthConfig();
  }
  if (!isValidClientId(clientId)) {
    throw new MicrosoftOAuthError("microsoft.client_id_invalid");
  }
  kvSet(CLIENT_ID_KEY, clientId);
  return getMicrosoftOAuthConfig();
}

function requireClientId(): string {
  const clientId = getMicrosoftClientId();
  if (!clientId) {
    throw new MicrosoftOAuthError("microsoft.client_id_missing", undefined, "not_configured");
  }
  return clientId;
}

async function postForm(url: string, body: URLSearchParams): Promise<TokenEndpointResponse> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new MicrosoftOAuthError("microsoft.network_error", { detail: message }, "network");
  }
  let payload: TokenEndpointResponse = {};
  try {
    payload = (await response.json()) as TokenEndpointResponse;
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const detail = payload.error_description || payload.error || `HTTP ${response.status}`;
    const traceCode = detail.match(/AADSTS\d+/)?.[0];
    const known = traceCode ? AADSTS_CODES[traceCode] : undefined;
    if (known && traceCode) {
      throw new MicrosoftOAuthError(known, { trace: traceCode }, payload.error);
    }
    throw new MicrosoftOAuthError("microsoft.login_failed", { detail }, payload.error);
  }
  return payload;
}

function tokenRecord(payload: TokenEndpointResponse, previous?: OAuthTokenRecord): OAuthTokenRecord {
  if (!payload.access_token) {
    throw new MicrosoftOAuthError("microsoft.access_token_missing");
  }
  const expiresIn =
    typeof payload.expires_in === "number" && payload.expires_in > 0
      ? payload.expires_in
      : 3_600;
  const refreshToken = payload.refresh_token || previous?.refreshToken;
  if (!refreshToken) {
    throw new MicrosoftOAuthError("microsoft.refresh_token_missing");
  }
  return {
    accessToken: payload.access_token,
    refreshToken,
    expiresAt: Date.now() + expiresIn * 1_000,
    scope: payload.scope || previous?.scope,
    tokenType: payload.token_type || previous?.tokenType,
  };
}

export async function startDeviceFlow(): Promise<MicrosoftDeviceCode> {
  const clientId = requireClientId();
  const payload = await postForm(
    DEVICE_CODE_URL,
    new URLSearchParams({ client_id: clientId, scope: MICROSOFT_SCOPES }),
  );
  const deviceCode = payload as unknown as {
    device_code?: string;
    user_code?: string;
    verification_uri?: string;
    expires_in?: number;
    interval?: number;
    message?: string;
  };
  if (!deviceCode.device_code || !deviceCode.user_code || !deviceCode.verification_uri) {
    throw new MicrosoftOAuthError("microsoft.device_code_missing");
  }
  return {
    deviceCode: deviceCode.device_code,
    userCode: deviceCode.user_code,
    verificationUri: deviceCode.verification_uri,
    expiresIn: deviceCode.expires_in ?? 900,
    interval: deviceCode.interval ?? 5,
    message: deviceCode.message,
  };
}

export type DeviceFlowPollResult =
  | { status: "pending" }
  | { status: "slow_down"; retryAfter: number }
  | { status: "connected"; tokens: OAuthTokenRecord; identity: MicrosoftIdentity };

export async function pollDeviceFlow(deviceCode: string): Promise<DeviceFlowPollResult> {
  const clientId = requireClientId();
  let payload: TokenEndpointResponse;
  try {
    payload = await postForm(
      TOKEN_URL,
      new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        client_id: clientId,
        device_code: deviceCode,
      }),
    );
  } catch (error) {
    if (error instanceof MicrosoftOAuthError) {
      if (error.kind === "authorization_pending") return { status: "pending" };
      if (error.kind === "slow_down") return { status: "slow_down", retryAfter: 8 };
      if (error.kind === "expired_token") {
        throw new MicrosoftOAuthError("microsoft.device_code_expired", undefined, "expired_token");
      }
      if (error.kind === "authorization_declined" || error.kind === "access_denied") {
        throw new MicrosoftOAuthError("microsoft.access_denied", undefined, "access_denied");
      }
    }
    throw error;
  }
  const tokens = tokenRecord(payload);
  const identity = decodeMicrosoftIdentity(payload.id_token);
  if (!identity) {
    throw new MicrosoftOAuthError("microsoft.identity_missing");
  }
  return { status: "connected", tokens, identity };
}

/** Decode the id_token payload. This is display/identity data only, not a
 * security check: the token was just fetched directly from Microsoft over TLS. */
export function decodeMicrosoftIdentity(idToken?: string): MicrosoftIdentity | null {
  if (!idToken) return null;
  const parts = idToken.split(".");
  if (parts.length < 2) return null;
  try {
    const json = Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString(
      "utf8",
    );
    const claims = JSON.parse(json) as Record<string, unknown>;
    const rawEmail =
      (typeof claims.preferred_username === "string" && claims.preferred_username) ||
      (typeof claims.email === "string" && claims.email) ||
      (typeof claims.upn === "string" && claims.upn) ||
      (typeof claims.unique_name === "string" && claims.unique_name) ||
      "";
    const email = rawEmail.trim().toLowerCase();
    if (!email.includes("@")) return null;
    return {
      email,
      name: typeof claims.name === "string" ? claims.name.trim() || undefined : undefined,
    };
  } catch {
    return null;
  }
}

export async function saveMicrosoftTokens(
  email: string,
  tokens: OAuthTokenRecord,
): Promise<void> {
  await saveOAuthTokens(email, tokens);
}

export async function clearMicrosoftTokens(email: string): Promise<void> {
  await deleteOAuthTokens(email);
}

async function refreshTokens(
  clientId: string,
  previous: OAuthTokenRecord,
): Promise<OAuthTokenRecord> {
  let payload: TokenEndpointResponse;
  try {
    payload = await postForm(
      TOKEN_URL,
      new URLSearchParams({
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: previous.refreshToken,
        scope: MICROSOFT_SCOPES,
      }),
    );
  } catch (error) {
    if (error instanceof MicrosoftOAuthError) {
      if (
        error.kind === "invalid_grant" ||
        error.kind === "interaction_required" ||
        error.kind === "consent_required"
      ) {
        throw new MicrosoftReauthRequiredError();
      }
    }
    throw error;
  }
  return tokenRecord(payload, previous);
}

/**
 * Return a usable access token, refreshing it shortly before expiry. Throws
 * MicrosoftReauthRequiredError when the refresh token was revoked.
 */
export async function getMicrosoftAccessToken(email: string): Promise<string> {
  const stored = await getOAuthTokens(email);
  if (!stored) throw new MicrosoftReauthRequiredError("microsoft.login_missing");
  if (stored.expiresAt - Date.now() > REFRESH_MARGIN_MS) return stored.accessToken;
  const clientId = requireClientId();
  const refreshed = await refreshTokens(clientId, stored);
  await saveOAuthTokens(email, refreshed);
  return refreshed.accessToken;
}