// Shared types used by both the Bun backend and the React UI.

import type { Notice } from "./errors.ts";

/**
 * Stored in place of a subject for a message that arrived without one. It is
 * data, not UI text: only the display layer translates it.
 */
export const NO_SUBJECT_SENTINEL = "(无主题)";

/**
 * Every batch operation works on at most this many conversations. A row is a
 * conversation however many messages it holds, and exporting one writes all
 * of its messages.
 */
export const MAX_BATCH_THREADS = 50;

export type ProviderId = "gmail" | "outlook" | "icloud" | "qq" | "163" | "imap";

/**
 * How an account authenticates. OAuth providers sign in through their own
 * service; custom accounts point at any IMAP/SMTP server with a password or
 * authorization code.
 */
export type ProviderAuth = "password" | "oauth" | "custom";

/** Wire security for a mail server port. */
export type ServerSecurity = "tls" | "starttls" | "none";

/**
 * Fully resolved server endpoints for one account. Preset providers derive
 * this from their preset; custom accounts store it in `servers_json`.
 */
export interface ServerSettings {
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapStartTLS: boolean;
  imapUser?: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpStartTLS: boolean;
  smtpUser?: string;
}

/** Server fields collected by the add-account sheet for custom IMAP. */
export interface CustomServerInput {
  imapHost: string;
  imapPort: number;
  imapSecurity: ServerSecurity;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: ServerSecurity;
  username?: string;
}

export type MailboxRole =
  | "inbox"
  | "sent"
  | "drafts"
  | "trash"
  | "spam"
  | "archive"
  | "all"
  | "custom";

export type SyncState =
  | "connecting"
  | "syncing"
  | "idle"
  | "error"
  | "offline"
  | "auth";

export interface SyncStatus {
  state: SyncState;
  /** Why the account is in `error` / `auth`; rendered through `errors.<code>`. */
  message?: Notice;
  lastSyncedAt?: string;
  progress?: string;
  /** How new mail is detected: IMAP IDLE or periodic polling. */
  mode?: "idle" | "polling";
}

export interface Account {
  id: string;
  email: string;
  /** Account label shown in the sidebar and account pickers. */
  displayName: string;
  /**
   * Name recipients see in the From header. An empty value falls back to
   * `displayName`; it never changes the account label.
   */
  senderName: string;
  provider: ProviderId;
  /** Present for custom IMAP accounts; presets resolve to their own servers. */
  servers?: ServerSettings;
  color: string;
  /** Optional square avatar chosen by the user, stored as an image data URL. */
  avatar?: string;
  sortOrder: number;
  disabled: boolean;
  createdAt: string;
  status: SyncStatus;
}

export interface Mailbox {
  accountId: string;
  path: string;
  name: string;
  role: MailboxRole;
  delimiter: string;
  specialUse?: string;
  subscribed: boolean;
  unread?: number;
  total?: number;
}

export interface Participant {
  name?: string;
  address: string;
}

export interface ThreadSummary {
  id: number;
  accountId: string;
  accountEmail: string;
  accountColor: string;
  /** Provider of the account that owns the thread (used for 163 red flags). */
  accountProvider: ProviderId;
  subject: string;
  snippet: string;
  participants: Participant[];
  lastDate: string;
  messageCount: number;
  hasUnread: boolean;
  hasStarred: boolean;
  hasAttachment: boolean;
  inInbox: boolean;
  hasSent: boolean;
  hasDraft: boolean;
  isTrash: boolean;
  isSpam: boolean;
  /** Newest message in the thread, used to fetch a list preview lazily. */
  latestMessageId: number | null;
  /**
   * One-time code carried by the newest message, when the detector is sure
   * enough to offer it. The UI only shows it while the code can still work.
   */
  otpCode?: string | null;
  /** 0 none, 1 low, 2 medium, 3 high; see `shared/otp.ts`. */
  otpConfidence?: number;
  /** When the coded message arrived, so freshness is judged on it, not on the thread. */
  otpDate?: string | null;
}

export interface Attachment {
  id: number;
  messageId: number;
  filename: string;
  mimeType: string;
  size: number;
  contentId?: string;
  isInline: boolean;
}

export interface MessageBody {
  html: string | null;
  text: string | null;
}

export interface MessageDetail {
  id: number;
  threadId: number;
  accountId: string;
  mailboxPath: string;
  uid: number;
  uidValidity: number;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  subject: string;
  from: Participant;
  to: Participant[];
  cc: Participant[];
  /** Addresses from the Reply-To header; empty when the message has none. */
  replyTo: Participant[];
  dateSent: string | null;
  dateReceived: string;
  snippet: string;
  size: number;
  hasAttachment: boolean;
  isUnread: boolean;
  isStarred: boolean;
  /** The server's \Answered flag: this message has already been replied to. */
  isAnswered: boolean;
  isDraft: boolean;
  bodyState: number;
  showImages: boolean;
  /** One-time code of this message, when the detector is sure enough. */
  otpCode?: string | null;
  otpConfidence?: number;
  body?: MessageBody | null;
  attachments: Attachment[];
}

/**
 * What a batch request does to every selected conversation.
 *
 * `archive`, `inbox`, `spam`, `notspam`, `trash` and `move` relocate the
 * messages; `delete` removes them for good; the rest only change flags.
 */
export type ThreadAction =
  | "archive"
  | "inbox"
  | "spam"
  | "notspam"
  | "trash"
  | "move"
  | "delete"
  | "read"
  | "unread"
  | "star"
  | "unstar";

/** Outcome of one conversation inside a batch request. */
export interface BatchThreadResult {
  threadId: number;
  ok: boolean;
  error?: Notice;
}

/**
 * Where a move goes. Either a role keyword (`archive`, `inbox`, `spam`,
 * `trash`) or the exact path of a folder of the conversation's account.
 */
export type MoveTarget = string;

export interface ThreadDetail {
  thread: ThreadSummary;
  messages: MessageDetail[];
}

/**
 * A file attached to an outgoing message. The bytes stay in the composer /
 * a local draft until the message is sent; the API caps both the individual
 * file and the total payload.
 */
export interface OutgoingAttachment {
  filename: string;
  mimeType: string;
  size: number;
  dataBase64: string;
}

export interface Draft {
  id: string;
  accountId: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  text: string;
  attachments: OutgoingAttachment[];
  inReplyTo: string | null;
  references: string[];
  updatedAt: string;
  /** Local message row for the copy currently stored in the Drafts folder. */
  serverMessageId?: number | null;
}

export interface SaveDraftResult {
  ok: true;
  id: string;
  /** Local message row created/updated in the Drafts folder, when synced. */
  serverMessageId: number | null;
  synced: boolean;
  warning?: Notice;
}

/** Everything needed to reopen a server-side draft in the composer. */
export interface DraftContent {
  messageId: number;
  threadId: number;
  accountId: string;
  /** Local draft row reused when the composer is saved again. */
  draftId?: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  text: string;
  attachments: OutgoingAttachment[];
  inReplyTo: string | null;
  references: string[];
}

export interface SendMessageInput {
  accountId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  html?: string;
  text?: string;
  attachments?: OutgoingAttachment[];
  inReplyTo?: string | null;
  references?: string[];
  draftId?: string | null;
  /** Server draft this compose session is replacing when it saves again. */
  draftMessageId?: number | null;
}

export interface SendMessageResult {
  ok: true;
  messageId: string;
  accepted: string[];
  sentMailbox: string | null;
  warning?: Notice;
}

export interface ProviderHelpStep {
  /** i18n key of the instruction, e.g. `providers.gmail.steps.0.text`. */
  text: string;
  /** i18n key of the link label, e.g. `providers.gmail.steps.0.action`. */
  action: string;
  url: string;
}

export interface ProviderPreset {
  id: ProviderId;
  /** i18n key, e.g. `providers.gmail.name`. */
  name: string;
  host: string;
  port: number;
  secure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  /** SMTP upgrade-on-connect (587) instead of implicit TLS (465). */
  smtpStartTLS?: boolean;
  auth: ProviderAuth;
  /** i18n key, e.g. `providers.gmail.authLabel`. */
  authLabel: string;
  /** i18n key of the one-line explanation next to the provider name. */
  authHint: string;
  /** i18n key of the longer guide shown under the form. */
  help: string;
  /** Numbered instructions with a deep link to the provider's settings. */
  steps: ProviderHelpStep[];
  color: string;
}

export interface CreateAccountInput {
  email: string;
  password: string;
  provider: ProviderId;
  /** Required for the custom IMAP provider. */
  servers?: CustomServerInput;
  displayName?: string;
  /** Empty values fall back to the display name when sending. */
  senderName?: string;
  /** Optional square avatar as an image data URL. */
  avatar?: string;
}

/** One Microsoft device-code sign-in round, returned by the API. */
export interface MicrosoftDeviceFlowStart {
  flowId: string;
  userCode: string;
  verificationUri: string;
  /** Seconds until the code expires. */
  expiresIn: number;
  /** Seconds the client should wait between polls. */
  interval: number;
}

export interface MicrosoftDeviceFlowPoll {
  status: "pending" | "slow_down" | "connected";
  /** Suggested delay before the next poll, in seconds. */
  retryAfter?: number;
  account?: Account;
}

export interface MicrosoftOAuthConfig {
  configured: boolean;
  clientId: string;
}

/** Launch-at-login preference, mirrored from the macOS LaunchAgent on disk. */
export interface AutostartStatus {
  /** Whether a login item currently exists for Bun Mail. */
  enabled: boolean;
  /** Whether this install can register one (packaged macOS app). */
  supported: boolean;
  /** Bundle path the login item will open, null when unsupported. */
  bundlePath: string | null;
  /** Why the setting is unavailable; null when supported. */
  reason: Notice | null;
}

/**
 * One reusable signature. `html` is the rich body that is appended to a
 * message; the settings editor edits it as plain text and converts back.
 */
export interface Signature {
  id: string;
  name: string;
  html: string;
}

/** Which kind of message a default signature applies to. */
export type SignatureKind = "new" | "reply";

/** Default signature ids for one account; null means "no signature". */
export interface SignatureDefault {
  new: string | null;
  reply: string | null;
}

/** Everything the signature settings page and the composer need. */
export interface SignatureState {
  signatures: Signature[];
  /** Keyed by account id; accounts without a choice are absent. */
  defaults: Record<string, SignatureDefault>;
  /** Place the signature under the quoted text instead of above it. */
  belowQuote: boolean;
}

export interface ThreadQuery {
  accountId?: string;
  mailboxPath?: string;
  view?: "unified" | "account" | "mailbox" | "sent" | "search" | "flagged";
  q?: string;
  /** Keep only threads that still have an unread message. */
  unreadOnly?: boolean;
  limit?: number;
  offset?: number;
}

export interface ApiError {
  error: Notice;
}

/** One message an export will write, named as the download will be. */
export interface EmlExportEntry {
  messageId: number;
  filename: string;
}

/** The messages an export would write, newest first. */
export interface EmlExportList {
  files: EmlExportEntry[];
}

/** One raw message, ready to be written to disk. */
export interface EmlContent {
  filename: string;
  /** The RFC 822 source as stored by the server, base64 encoded. */
  contentBase64: string;
}

/** What a filing rule looks at. */
export type RuleField =
  | "from"
  | "fromDomain"
  | "subject"
  | "body"
  | "to"
  | "cc"
  | "hasAttachment"
  | "olderThanDays";

/** One condition of a rule. Every condition of a rule has to match. */
export interface RuleCondition {
  field: RuleField;
  /**
   * The text to look for. "yes" and "no" answer the attachment condition,
   * a number of days answers the age condition, and every other field takes
   * the text to look for.
   */
  value: string;
}

/**
 * A rule that files mail on its own. The mail that matches goes to a folder
 * of the account on the server; with `keepInInbox` it stays in the inbox and
 * a copy is filed, without it the mail is moved.
 */
export interface Rule {
  id: string;
  accountId: string;
  /** A name for the rule, shown in the list. */
  name: string;
  /** Whether the rule runs at all. */
  enabled: boolean;
  /** Server path of the folder the matched mail goes to. */
  targetPath: string;
  /** True keeps the mail in the inbox and files a copy of it. */
  keepInInbox: boolean;
  conditions: RuleCondition[];
  sortOrder: number;
  createdAt: string;
}