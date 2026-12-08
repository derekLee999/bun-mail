// Contract for Bun Mail's own encrypted account backup format (".bmail").
//
// The file is a JSON envelope whose payload is encrypted with AES-256-GCM;
// the key is derived from a user-entered password with scrypt. Account
// credentials (IMAP passwords or Microsoft OAuth tokens) and the AI
// translation API keys travel inside the encrypted payload, so the envelope
// itself must never carry readable account data.

import type { Notice } from "./errors.ts";
import type { AiProtocol, AiProviderId, AiThinking } from "./translate.ts";
import type { ProviderId, ServerSettings } from "./types.ts";

export const BMAIL_FORMAT = "bmail";
export const BMAIL_PAYLOAD_FORMAT = "bmail-payload";
export const BMAIL_VERSION = 1;
export const BMAIL_EXTENSION = ".bmail";

/** Shortest password accepted when creating a backup. */
export const BMAIL_MIN_PASSWORD = 8;
export const BMAIL_MAX_PASSWORD = 256;

/** Hard cap for a single backup file, including avatars and credentials. */
export const BMAIL_MAX_FILE_BYTES = 32 * 1024 * 1024;
export const BMAIL_MAX_ACCOUNTS = 100;

/** OAuth grant copied into a backup for Outlook accounts. */
export interface BmailOAuthTokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  scope?: string;
  tokenType?: string;
}

/** One account inside the encrypted payload. */
export interface BmailAccount {
  email: string;
  displayName: string;
  senderName: string;
  provider: ProviderId;
  /** Custom IMAP/SMTP endpoints; only present for the "imap" provider. */
  servers?: ServerSettings;
  avatar?: string;
  color?: string;
  /** Password / authorization code for password-based providers. */
  password?: string;
  /** Microsoft grant for OAuth providers when the source keychain had one. */
  oauth?: BmailOAuthTokens;
}

/** One AI translation provider inside the encrypted payload. */
export interface BmailAiProvider {
  id: AiProviderId;
  protocol: AiProtocol;
  baseUrl: string;
  model: string;
  thinking: AiThinking;
  /** True while this provider was tested and switched on. */
  verified: boolean;
  /** Keychain key for this provider; absent when the source had none. */
  apiKey?: string;
}

/**
 * The AI translation settings a backup carries. Only present when at least
 * one provider is configured, so backups made without AI translation (and
 * backups made before this section existed) stay unchanged.
 */
export interface BmailTranslate {
  /** The provider translation used; null while AI translation was off. */
  active: AiProviderId | null;
  providers: BmailAiProvider[];
}

export interface BmailPayload {
  format: typeof BMAIL_PAYLOAD_FORMAT;
  version: number;
  createdAt: string;
  accounts: BmailAccount[];
  translate?: BmailTranslate;
}

/** API response for POST /api/accounts/export. */
export interface AccountExportResult {
  fileName: string;
  content: string;
  accountCount: number;
  /**
   * Non-fatal gaps, e.g. a keychain entry that was missing at export time.
   * Imported accounts without credentials will need to be signed in again.
   */
  warnings: Notice[];
}

export type AccountImportStatus = "added" | "skipped" | "failed";

/** What an import did with the backup's AI translation settings. */
export interface AccountImportTranslateResult {
  /** Providers whose configuration and key were written. */
  restored: AiProviderId[];
  /** The provider translation uses after the import; null when none is on. */
  active: AiProviderId | null;
  /** Providers the backup listed that could not be restored. */
  warnings: Notice[];
}

export interface AccountImportItem {
  email: string;
  displayName?: string;
  status: AccountImportStatus;
  /** Why the account was skipped or failed. */
  reason?: Notice;
  /** The account was added but still needs attention, e.g. a new sign-in. */
  warning?: Notice;
}

/** API response for POST /api/accounts/import. */
export interface AccountImportResult {
  added: number;
  skipped: number;
  failed: number;
  results: AccountImportItem[];
  /** Creation time recorded in the encrypted payload, when present. */
  exportedAt: string | null;
  /** Absent when the backup carried no AI translation settings. */
  translate?: AccountImportTranslateResult;
}
