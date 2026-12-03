// Shared types used by both the Bun backend and the React UI.

export type ProviderId = "gmail" | "qq" | "163";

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
  message?: string;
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
  dateSent: string | null;
  dateReceived: string;
  snippet: string;
  size: number;
  hasAttachment: boolean;
  isUnread: boolean;
  isStarred: boolean;
  isDraft: boolean;
  bodyState: number;
  showImages: boolean;
  body?: MessageBody | null;
  attachments: Attachment[];
}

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
  warning?: string;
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
  warning?: string;
}

export interface ProviderHelpStep {
  text: string;
  action: string;
  url: string;
}

export interface ProviderPreset {
  id: ProviderId;
  name: string;
  host: string;
  port: number;
  secure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  authLabel: string;
  /** One-line explanation shown next to the provider name. */
  authHint: string;
  help: string;
  /** Numbered instructions with a deep link to the provider's settings. */
  steps: ProviderHelpStep[];
  color: string;
}

export interface CreateAccountInput {
  email: string;
  password: string;
  provider: ProviderId;
  displayName?: string;
  /** Empty values fall back to the display name when sending. */
  senderName?: string;
  /** Optional square avatar as an image data URL. */
  avatar?: string;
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
  error: string;
}