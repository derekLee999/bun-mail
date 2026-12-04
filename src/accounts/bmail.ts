// Encrypted ".bmail" account backup format.
//
// The outer JSON envelope only carries public KDF/cipher parameters. The
// payload (account metadata plus credentials) is encrypted with AES-256-GCM
// and an scrypt-derived key, so neither the file nor its header reveals
// account addresses or keychain contents.

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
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
} from "../../shared/bmail.ts";
import {
  PROVIDER_ORDER,
  ServerSettingsError,
  isCustomProvider,
  isOAuthProvider,
  normalizeCustomServers,
} from "../../shared/providers.ts";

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

export class BmailError extends Error {
  readonly code: "format" | "password" | "payload" | "too-large";

  constructor(message: string, code: BmailError["code"] = "format") {
    super(message);
    this.name = "BmailError";
    this.code = code;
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
}

/** A friendly default file name for the macOS save panel. */
export function bmailFileName(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}`;
  return `Bun Mail 账号备份 ${date} ${time}.bmail`;
}

/** Encrypt one account list into the `.bmail` JSON document. */
export function encryptBmail(
  accounts: BmailAccount[],
  password: string,
  now = new Date(),
): string {
  assertBackupPassword(password);
  if (accounts.length > BMAIL_MAX_ACCOUNTS) {
    throw new BmailError(`一次最多导出 ${BMAIL_MAX_ACCOUNTS} 个账号`, "payload");
  }

  const normalized = accounts.map((account, index) => normalizeBmailAccount(account, index));
  if (!normalized.length) throw new BmailError("没有可导出的账号", "payload");

  const payload: BmailPayload = {
    format: BMAIL_PAYLOAD_FORMAT,
    version: BMAIL_VERSION,
    createdAt: now.toISOString(),
    accounts: normalized,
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
    throw new BmailError("账号备份超过 32 MB，请减少账号、头像后再导出", "too-large");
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
    throw new BmailError("备份文件内容为空");
  }
  const normalized = content.replace(/^\uFEFF/, "").trim();
  if (Buffer.byteLength(normalized) > BMAIL_MAX_FILE_BYTES) {
    throw new BmailError("备份文件超过 32 MB，无法导入", "too-large");
  }
  if (typeof password !== "string" || !password) {
    throw new BmailError("请输入打开备份的密码", "password");
  }
  if (password.length > BMAIL_MAX_PASSWORD) {
    throw new BmailError("备份密码过长", "password");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(normalized);
  } catch {
    throw new BmailError("不是有效的 .bmail 备份文件");
  }
  const envelope = normalizeEnvelope(parsed);

  const salt = decodeBase64(envelope.kdf.salt, "加密盐值");
  const iv = decodeBase64(envelope.cipher.iv, "加密 IV");
  const tag = decodeBase64(envelope.cipher.tag, "加密校验值");
  const ciphertext = decodeBase64(envelope.data, "加密数据");
  if (salt.byteLength !== SALT_BYTES || iv.byteLength !== IV_BYTES || tag.byteLength !== TAG_BYTES) {
    throw new BmailError("备份文件的加密参数异常");
  }
  if (!ciphertext.byteLength) throw new BmailError("备份文件里没有账号数据");

  let plaintext: Buffer;
  try {
    const key = deriveKey(password, salt);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new BmailError("密码错误或备份文件已损坏", "password");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(plaintext.toString("utf8"));
  } catch {
    throw new BmailError("备份内容无法读取，请确认文件没有被修改");
  }
  if (!isRecord(payload) || payload.format !== BMAIL_PAYLOAD_FORMAT) {
    throw new BmailError("不是 Bun Mail 的账号备份内容");
  }
  if (payload.version !== BMAIL_VERSION) {
    throw new BmailError("备份内容版本不受支持");
  }
  if (!Array.isArray(payload.accounts)) {
    throw new BmailError("备份内容里没有账号列表");
  }
  if (payload.accounts.length > BMAIL_MAX_ACCOUNTS) {
    throw new BmailError(`备份里的账号超过 ${BMAIL_MAX_ACCOUNTS} 个`, "payload");
  }

  return {
    createdAt:
      typeof payload.createdAt === "string" && !Number.isNaN(Date.parse(payload.createdAt))
        ? payload.createdAt
        : envelope.createdAt,
    accounts: payload.accounts,
  };
}

/**
 * Validate and normalize one account from a decrypted payload. Import calls
 * this per account so a single damaged entry does not discard the rest.
 */
export function normalizeBmailAccount(input: unknown, position?: number): BmailAccount {
  if (!isRecord(input)) throw accountError(position, "账号数据格式无效");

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
      throw accountError(position, "账号密码格式无效");
    }
    if (input.password.length > MAX_CREDENTIAL_CHARS) {
      throw accountError(position, "账号密码过长");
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
      throw accountError(position, "账号头像数据无效");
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
    throw new BmailError("不是有效的 .bmail 备份文件");
  }
  if (value.version !== BMAIL_VERSION) {
    throw new BmailError("这个 .bmail 备份文件的版本不受支持");
  }
  const kdf = value.kdf;
  const cipher = value.cipher;
  if (!isRecord(kdf) || !isRecord(cipher)) {
    throw new BmailError("备份文件缺少加密信息");
  }
  if (
    kdf.algorithm !== "scrypt" ||
    kdf.n !== SCRYPT_N ||
    kdf.r !== SCRYPT_R ||
    kdf.p !== SCRYPT_P ||
    kdf.keyLength !== SCRYPT_KEY_BYTES
  ) {
    throw new BmailError("备份文件使用了不支持的加密参数");
  }
  if (cipher.algorithm !== "aes-256-gcm") {
    throw new BmailError("备份文件使用了不支持的加密算法");
  }
  if (typeof value.data !== "string" || !BASE64_PATTERN.test(value.data)) {
    throw new BmailError("备份文件的加密数据无效");
  }
  if (typeof kdf.salt !== "string" || typeof cipher.iv !== "string" || typeof cipher.tag !== "string") {
    throw new BmailError("备份文件的加密参数无效");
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
    throw accountError(position, "自定义邮箱缺少服务器设置");
  }

  const readSecurity = (secure: unknown, starttls: unknown): "tls" | "starttls" | "none" => {
    if (typeof secure !== "boolean") {
      throw accountError(position, "服务器设置缺少加密方式");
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
      throw accountError(position, `服务器设置无效：${error.message}`);
    }
    throw error;
  }
}

function normalizeOAuth(input: unknown, position?: number): BmailOAuthTokens {
  if (!isRecord(input)) throw accountError(position, "Microsoft 登录信息格式无效");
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
    throw accountError(position, "Microsoft 登录信息不完整");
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
  if (typeof value !== "string") throw accountError(position, "缺少邮箱地址");
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 320 || !email.includes("@") || /\s/.test(email)) {
    throw accountError(position, "邮箱地址无效");
  }
  return email;
}

function readProvider(value: unknown, position?: number): ProviderId {
  if (typeof value !== "string" || !PROVIDER_ORDER.includes(value as ProviderId)) {
    throw accountError(position, "不支持的邮箱服务商");
  }
  return value as ProviderId;
}

function readName(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

function decodeBase64(value: unknown, label: string): Buffer {
  if (typeof value !== "string" || !value || !BASE64_PATTERN.test(value)) {
    throw new BmailError(`备份文件的${label}无效`);
  }
  const bytes = Buffer.from(value, "base64");
  if (!bytes.byteLength) throw new BmailError(`备份文件的${label}无效`);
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
    throw new BmailError("请设置备份密码", "password");
  }
  if (password.length < BMAIL_MIN_PASSWORD) {
    throw new BmailError(`备份密码至少需要 ${BMAIL_MIN_PASSWORD} 个字符`, "password");
  }
  if (password.length > BMAIL_MAX_PASSWORD) {
    throw new BmailError(`备份密码不能超过 ${BMAIL_MAX_PASSWORD} 个字符`, "password");
  }
}

function accountError(position: number | undefined, message: string): BmailError {
  return new BmailError(
    position == null ? message : `第 ${position + 1} 个账号：${message}`,
    "payload",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
