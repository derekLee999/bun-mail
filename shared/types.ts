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
  displayName: string;
  provider: ProviderId;
  color: string;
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

export interface Draft {
  id: string;
  accountId: string | null;
  to: string;
  cc: string;
  subject: string;
  body: string;
  updatedAt: string;
}

export interface ProviderPreset {
  id: ProviderId;
  name: string;
  host: string;
  port: number;
  secure: boolean;
  authLabel: string;
  help: string;
  color: string;
}

export interface CreateAccountInput {
  email: string;
  password: string;
  provider: ProviderId;
  displayName?: string;
}

export interface ThreadQuery {
  accountId?: string;
  mailboxPath?: string;
  view?: "unified" | "account" | "mailbox" | "sent" | "search";
  q?: string;
  limit?: number;
  offset?: number;
}

export interface ApiError {
  error: string;
}