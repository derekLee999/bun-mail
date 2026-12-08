// Encrypted ".bmail" account backup format.
//
// The outer JSON envelope only carries public KDF/cipher parameters. The
// payload (account metadata plus credentials, and the AI translation
// settings with their API keys) is encrypted with AES-256-GCM and an
// scrypt-derived key, so neither the file nor its header reveals account
// addresses or keychain contents.

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import type { ErrorParams } from "../../shared/errors.ts";
import type { ProviderId, ServerSettings } from "../../shared/types.ts";
import {
  BMAIL_FORMAT,
  BMAIL_MAX_ACCOUNTS,
  BMAIL_MAX_FILE_BYTES,
  BMAIL_MAX_PASSWORD,
  BMAIL_MIN_PASSWORD,
  BMAIL_PAYLOAD_FORMAT,
  BMAIL_VERSION,
  type BmailAccount,
  type BmailOAuthTokens,
  type BmailPayload,
  type BmailTranslate,
} from "../../shared/bmail.ts";
import {
  PROVIDER_ORDER,
  ServerSettingsError,
  isCustomProvider,
  isOAuthProvider,
  normalizeCustomServers,
} from "../../shared/providers.ts";
import { AppError } from "../errors.ts";
import { t } from "../i18n.ts";

const SCRYPT_N = 32_768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_BYTES = 32;
// 128 * N * r is 32 MB for the chosen parameters; Node's default maxmem is
// exactly 32 MB, so give scrypt a little headroom instead of failing.
const SCRYPT_MAX_MEM = 64 * 1024 * 1024;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const AAD = Buffer.from("bmail:v1", "utf8");
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const AVATAR_PATTERN = /^data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_AVATAR_CHARS = 400_000;
const MAX_CREDENTIAL_CHARS = 16_384;
const COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
/** The file-size cap in MB, as the messages state it. */
const MAX_FILE_MB = BMAIL_MAX_FILE_BYTES / 1024 / 1024;

/** What went wrong, for callers that branch on it; never shown to the user. */
export type BmailErrorKind = "format" | "password" | "payload" | "too-large";

export class BmailError extends AppError {
  constructor(
    code: string,
    params?: ErrorParams,
    readonly kind: BmailErrorKind = "format",
  ) {
    super(code, params, 400);
    this.name = "BmailError";
  }
}

interface BmailEnvelope {
  format: typeof BMAIL_FORMAT;
  version: number;
  createdAt: string | null;
  kdf: {
    algorithm: "scrypt";
    salt: string;
    n: number;
    r: number;
    p: number;
    keyLength: number;
  };
  cipher: {
    algorithm: "aes-256-gcm";
    iv: string;
    tag: string;
  };
  data: string;
}

export interface DecryptedBmailPayload {
  createdAt: string | null;
  /** Raw account objects; import normalizes each one separately. */
  accounts: unknown[];
  /**
   * The raw AI translation section, or undefined for a backup without one.
   * Import validates it, so a section this version cannot read never
   * discards the accounts.
   */
  translate?: unknown;
}

/** A friendly default file name for the macOS save panel. */
export function bmailFileName(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}`;
  return t("server.backup.fileName", { date, time });
}

/**
 * Encrypt one account list, and optionally the AI translation settings, into
 * the `.bmail` JSON document.
 */
export function encryptBmail(
  accounts: BmailAccount[],
  password: string,
  now = new Date(),
  translate?: BmailTranslate | null,
): string {
  assertBackupPassword(password);
  if (accounts.length > BMAIL_MAX_ACCOUNTS) {
    throw new BmailError(
      "bmail.export_too_many_accounts",
      { max: BMAIL_MAX_ACCOUNTS },
      "payload",
    );
  }

  const normalized = accounts.map((account, index) => normalizeBmailAccount(account, index));
  if (!normalized.length) throw new BmailError("bmail.no_accounts", undefined, "payload");

  const payload: BmailPayload = {
    format: BMAIL_PAYLOAD_FORMAT,
    version: BMAIL_VERSION,
    createdAt: now.toISOString(),
    accounts: normalized,
    ...(translate ? { translate } : {}),
  };

  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = deriveKey(password, salt);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  const envelope: BmailEnvelope = {
    format: BMAIL_FORMAT,
    version: BMAIL_VERSION,
    createdAt: payload.createdAt,
    kdf: {
      algorithm: "scrypt",
      salt: salt.toString("base64"),
      n: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      keyLength: SCRYPT_KEY_BYTES,
    },
    cipher: {
      algorithm: "aes-256-gcm",
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
    },
    data: ciphertext.toString("base64"),
  };

  const content = JSON.stringify(envelope, null, 2);
  if (Buffer.byteLength(content) > BMAIL_MAX_FILE_BYTES) {
    throw new BmailError("bmail.backup_too_large", { max: MAX_FILE_MB }, "too-large");
  }
  return content;
}

/**
 * Decrypt a `.bmail` file. A failed AES-GCM authentication is reported as a
 * wrong password, because that is the only failure a user can fix; malformed
 * containers are rejected before any key derivation is attempted.
 */
export function decryptBmail(content: string, password: string): DecryptedBmailPayload {
  if (typeof content !== "string" || !content.trim()) {
    throw new BmailError("bmail.file_empty");
  }
  const normalized = content.replace(/^\uFEFF/, "").trim();
  if (Buffer.byteLength(normalized) > BMAIL_MAX_FILE_BYTES) {
    throw new BmailError("bmail.file_too_large", { max: MAX_FILE_MB }, "too-large");
  }
  if (typeof password !== "string" || !password) {
    throw new BmailError("bmail.open_password_required", undefined, "password");
  }
  if (password.length > BMAIL_MAX_PASSWORD) {
    throw new BmailError("bmail.password_too_long", { max: BMAIL_MAX_PASSWORD }, "password");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(normalized);
  } catch {
    throw new BmailError("bmail.file_invalid");
  }
  const envelope = normalizeEnvelope(parsed);

  const salt = decodeBase64(envelope.kdf.salt, "bmail.salt_invalid");
  const iv = decodeBase64(envelope.cipher.iv, "bmail.iv_invalid");
  const tag = decodeBase64(envelope.cipher.tag, "bmail.tag_invalid");
  const ciphertext = decodeBase64(envelope.data, "bmail.data_invalid");
  if (salt.byteLength !== SALT_BYTES || iv.byteLength !== IV_BYTES || tag.byteLength !== TAG_BYTES) {
    throw new BmailError("bmail.crypto_params_malformed");
  }
  if (!ciphertext.byteLength) throw new BmailError("bmail.no_data");

  let plaintext: Buffer;
  try {
    const key = deriveKey(password, salt);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new BmailError("bmail.password_wrong", undefined, "password");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(plaintext.toString("utf8"));
  } catch {
    throw new BmailError("bmail.payload_unreadable");
  }
  if (!isRecord(payload) || payload.format !== BMAIL_PAYLOAD_FORMAT) {
    throw new BmailError("bmail.payload_invalid");
  }
  if (payload.version !== BMAIL_VERSION) {
    throw new BmailError("bmail.payload_version_unsupported");
  }
  if (!Array.isArray(payload.accounts)) {
    throw new BmailError("bmail.accounts_missing");
  }
  if (payload.accounts.length > BMAIL_MAX_ACCOUNTS) {
    throw new BmailError(
      "bmail.import_too_many_accounts",
      { max: BMAIL_MAX_ACCOUNTS },
      "payload",
    );
  }

  return {
    createdAt:
      typeof payload.createdAt === "string" && !Number.isNaN(Date.parse(payload.createdAt))
        ? payload.createdAt
        : envelope.createdAt,
    accounts: payload.accounts,
    ...(payload.translate === undefined ? {} : { translate: payload.translate }),
  };
}

/**
 * Validate and normalize one account from a decrypted payload. Import calls
 * this per account so a single damaged entry does not discard the rest.
 */
export function normalizeBmailAccount(input: unknown, position?: number): BmailAccount {
  if (!isRecord(input)) throw accountError(position, "bmail.account_invalid");

  const email = readEmail(input.email, position);
  const provider = readProvider(input.provider, position);
  const displayName =
    readName(input.displayName, 60) || email.split("@")[0] || email;
  const senderName = readName(input.senderName, 60);

  let servers: ServerSettings | undefined;
  if (isCustomProvider(provider)) {
    servers = normalizeImportedServers(input.servers, email, position);
  }

  let password: string | undefined;
  if (!isOAuthProvider(provider) && input.password != null) {
    if (typeof input.password !== "string") {
      throw accountError(position, "bmail.account_password_invalid");
    }
    if (input.password.length > MAX_CREDENTIAL_CHARS) {
      throw accountError(position, "bmail.account_password_too_long");
    }
    if (input.password) password = input.password;
  }

  let oauth: BmailOAuthTokens | undefined;
  if (isOAuthProvider(provider) && input.oauth != null) {
    oauth = normalizeOAuth(input.oauth, position);
  }

  let avatar: string | undefined;
  if (input.avatar != null && input.avatar !== "") {
    if (
      typeof input.avatar !== "string" ||
      input.avatar.length > MAX_AVATAR_CHARS ||
      !AVATAR_PATTERN.test(input.avatar)
    ) {
      throw accountError(position, "bmail.account_avatar_invalid");
    }
    avatar = input.avatar;
  }

  const color =
    typeof input.color === "string" && COLOR_PATTERN.test(input.color)
      ? input.color
      : undefined;

  return {
    email,
    displayName,
    senderName,
    provider,
    ...(servers ? { servers } : {}),
    ...(avatar ? { avatar } : {}),
    ...(color ? { color } : {}),
    ...(password ? { password } : {}),
    ...(oauth ? { oauth } : {}),
  };
}

function normalizeEnvelope(value: unknown): BmailEnvelope {
  if (!isRecord(value) || value.format !== BMAIL_FORMAT) {
    throw new BmailError("bmail.file_invalid");
  }
  if (value.version !== BMAIL_VERSION) {
    throw new BmailError("bmail.file_version_unsupported");
  }
  const kdf = value.kdf;
  const cipher = value.cipher;
  if (!isRecord(kdf) || !isRecord(cipher)) {
    throw new BmailError("bmail.crypto_info_missing");
  }
  if (
    kdf.algorithm !== "scrypt" ||
    kdf.n !== SCRYPT_N ||
    kdf.r !== SCRYPT_R ||
    kdf.p !== SCRYPT_P ||
    kdf.keyLength !== SCRYPT_KEY_BYTES
  ) {
    throw new BmailError("bmail.kdf_unsupported");
  }
  if (cipher.algorithm !== "aes-256-gcm") {
    throw new BmailError("bmail.cipher_unsupported");
  }
  if (typeof value.data !== "string" || !BASE64_PATTERN.test(value.data)) {
    throw new BmailError("bmail.data_invalid");
  }
  if (typeof kdf.salt !== "string" || typeof cipher.iv !== "string" || typeof cipher.tag !== "string") {
    throw new BmailError("bmail.crypto_params_invalid");
  }

  return {
    format: BMAIL_FORMAT,
    version: BMAIL_VERSION,
    createdAt:
      typeof value.createdAt === "string" && !Number.isNaN(Date.parse(value.createdAt))
        ? value.createdAt
        : null,
    kdf: {
      algorithm: "scrypt",
      salt: kdf.salt,
      n: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      keyLength: SCRYPT_KEY_BYTES,
    },
    cipher: {
      algorithm: "aes-256-gcm",
      iv: cipher.iv,
      tag: cipher.tag,
    },
    data: value.data,
  };
}

function normalizeImportedServers(
  input: unknown,
  email: string,
  position?: number,
): ServerSettings {
  if (!isRecord(input)) {
    throw accountError(position, "bmail.account_servers_missing");
  }

  const readSecurity = (secure: unknown, starttls: unknown): "tls" | "starttls" | "none" => {
    if (typeof secure !== "boolean") {
      throw accountError(position, "bmail.account_security_missing");
    }
    if (secure) return "tls";
    if (starttls === true) return "starttls";
    return "none";
  };

  try {
    const normalized = normalizeCustomServers(
      {
        imapHost: input.imapHost,
        imapPort: input.imapPort,
        imapSecurity: readSecurity(input.imapSecure, input.imapStartTLS),
        smtpHost: input.smtpHost,
        smtpPort: input.smtpPort,
        smtpSecurity: readSecurity(input.smtpSecure, input.smtpStartTLS),
        username: input.imapUser,
      },
      email,
    );
    const smtpUser =
      typeof input.smtpUser === "string" && input.smtpUser.trim()
        ? input.smtpUser.trim().slice(0, 320)
        : normalized.smtpUser;
    return {
      ...normalized,
      imapUser: normalized.imapUser || email,
      smtpUser: smtpUser || email,
    };
  } catch (error) {
    if (error instanceof ServerSettingsError) {
      // The specific server problem keeps its own code and params; the account
      // position travels with them for the caller.
      throw accountError(position, error.code, error.params);
    }
    throw error;
  }
}

function normalizeOAuth(input: unknown, position?: number): BmailOAuthTokens {
  if (!isRecord(input)) throw accountError(position, "bmail.account_oauth_invalid");
  const { accessToken, refreshToken, expiresAt } = input;
  if (
    typeof accessToken !== "string" ||
    !accessToken ||
    accessToken.length > MAX_CREDENTIAL_CHARS ||
    typeof refreshToken !== "string" ||
    !refreshToken ||
    refreshToken.length > MAX_CREDENTIAL_CHARS ||
    typeof expiresAt !== "number" ||
    !Number.isFinite(expiresAt) ||
    expiresAt < 0
  ) {
    throw accountError(position, "bmail.account_oauth_incomplete");
  }
  return {
    accessToken,
    refreshToken,
    expiresAt,
    ...(typeof input.scope === "string" && input.scope.length <= 2_048
      ? { scope: input.scope }
      : {}),
    ...(typeof input.tokenType === "string" && input.tokenType.length <= 2_048
      ? { tokenType: input.tokenType }
      : {}),
  };
}

function readEmail(value: unknown, position?: number): string {
  if (typeof value !== "string") throw accountError(position, "bmail.account_email_missing");
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 320 || !email.includes("@") || /\s/.test(email)) {
    throw accountError(position, "bmail.account_email_invalid");
  }
  return email;
}

function readProvider(value: unknown, position?: number): ProviderId {
  if (typeof value !== "string" || !PROVIDER_ORDER.includes(value as ProviderId)) {
    throw accountError(position, "bmail.account_provider_unsupported");
  }
  return value as ProviderId;
}

function readName(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

function decodeBase64(value: unknown, code: string): Buffer {
  if (typeof value !== "string" || !value || !BASE64_PATTERN.test(value)) {
    throw new BmailError(code);
  }
  const bytes = Buffer.from(value, "base64");
  if (!bytes.byteLength) throw new BmailError(code);
  return bytes;
}

function deriveKey(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, SCRYPT_KEY_BYTES, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAX_MEM,
  });
}

function assertBackupPassword(password: string): void {
  if (typeof password !== "string" || !password) {
    throw new BmailError("bmail.password_required", undefined, "password");
  }
  if (password.length < BMAIL_MIN_PASSWORD) {
    throw new BmailError("bmail.password_too_short", { min: BMAIL_MIN_PASSWORD }, "password");
  }
  if (password.length > BMAIL_MAX_PASSWORD) {
    throw new BmailError("bmail.password_too_long", { max: BMAIL_MAX_PASSWORD }, "password");
  }
}

/**
 * One damaged account inside a backup. The 1-based `position` travels with the
 * notice (the import result already lists the account's address, so the text
 * itself does not repeat it).
 */
function accountError(position: number | undefined, code: string, params?: ErrorParams): BmailError {
  return new BmailError(
    code,
    { ...params, ...(position == null ? {} : { position: position + 1 }) },
    "payload",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
