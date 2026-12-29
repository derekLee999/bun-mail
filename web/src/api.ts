import type {
  Account,
  AutostartStatus,
  BatchThreadResult,
  EmlContent,
  EmlExportList,
  CreateAccountInput,
  Draft,
  DraftContent,
  Mailbox,
  MessageBody,
  MicrosoftDeviceFlowPoll,
  MicrosoftDeviceFlowStart,
  MicrosoftOAuthConfig,
  OutgoingAttachment,
  Participant,
  Rule,
  RuleCondition,
  SaveDraftResult,
  SendMessageInput,
  SendMessageResult,
  SignatureKind,
  SignatureState,
  ThreadAction,
  ThreadDetail,
} from "@shared/types";
import type { UpdateSnapshot } from "@shared/update";
import type { NotificationSettings } from "@shared/notify";
import type { AccountExportResult, AccountImportResult } from "@shared/bmail";
import type {
  AiConfigInput,
  AiExplainInput,
  AiModelListInput,
  AiProviderId,
  AiSelectionExplanation,
  AiTestResult,
  AiTranslationConfig,
  TranslateFormat,
  TranslateTarget,
} from "@shared/translate";

import { isNotice, type Notice } from "@shared/errors.ts";
import { ApiError } from "./lib/errors.ts";
import { isTauri } from "./lib/native.ts";

export { isTauri };

export const API_BASE: string =
  (import.meta.env.VITE_API_BASE as string | undefined) ??
  (isTauri() ? "http://127.0.0.1:43117" : "");

/**
 * A remote image URL as the local image proxy expects it. The proxy rejects
 * private hosts and caps the response, so email images and the larger
 * originals behind image links must all go through this one form.
 */
export function imageProxyUrl(src: string): string {
  return `${API_BASE}/api/image?url=${encodeURIComponent(src)}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    cache: "no-store",
    ...init,
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { error: text };
    }
  }
  if (!response.ok) {
    const body =
      payload && typeof payload === "object" && "error" in payload
        ? (payload as { error: unknown }).error
        : null;
    if (isNotice(body)) {
      throw new ApiError(body.code, body.params, body.message, response.status);
    }
    // Not our JSON (a proxy error page, a crashed sidecar): keep the raw text.
    const detail = typeof body === "string" ? body : text.trim();
    throw new ApiError("internal", undefined, detail || undefined, response.status);
  }
  return payload as T;
}

export const api = {
  accounts: () => request<Account[]>("/api/accounts"),

  /** Tells the sidecar which language to phrase its own texts in. */
  setLocale: (locale: string) =>
    request<{ ok: true; locale: string }>("/api/locale", {
      method: "POST",
      body: JSON.stringify({ locale }),
    }),

  createAccount: (input: CreateAccountInput) =>
    request<Account>("/api/accounts", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  exportAccounts: (password: string) =>
    request<AccountExportResult>("/api/accounts/export", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),

  importAccounts: (content: string, password: string) =>
    request<AccountImportResult>("/api/accounts/import", {
      method: "POST",
      body: JSON.stringify({ content, password }),
    }),

  deleteAccount: (id: string) =>
    request<{ ok: true }>(`/api/accounts/${id}`, { method: "DELETE" }),

  setAccountNames: (id: string, input: { displayName: string; senderName: string }) =>
    request<Account>(`/api/accounts/${id}/name`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  setAccountAvatar: (id: string, avatar: string) =>
    request<Account>(`/api/accounts/${id}/avatar`, {
      method: "POST",
      body: JSON.stringify({ avatar }),
    }),

  reconnect: (id: string) =>
    request<{ ok: true }>(`/api/accounts/${id}/reconnect`, { method: "POST" }),

  openExternal: (url: string) =>
    request<{ ok: true }>("/api/open-external", {
      method: "POST",
      body: JSON.stringify({ url }),
    }),

  setPassword: (id: string, password: string) =>
    request<{ ok: true }>(`/api/accounts/${id}/password`, {
      method: "POST",
      body: JSON.stringify({ password }),
    }),

  microsoftOAuth: () => request<MicrosoftOAuthConfig>("/api/oauth/microsoft"),

  autostart: () => request<AutostartStatus>("/api/settings/autostart"),

  setAutostart: (enabled: boolean) =>
    request<AutostartStatus>("/api/settings/autostart", {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),

  notificationSettings: () =>
    request<NotificationSettings>("/api/settings/notifications"),

  /** The server rejects a sound window that is not shorter than a day. */
  setNotificationSettings: (settings: NotificationSettings) =>
    request<NotificationSettings>("/api/settings/notifications", {
      method: "POST",
      body: JSON.stringify(settings),
    }),

  /** Banner plus sound, whatever the settings say, to check the OS permission. */
  sendTestNotification: () =>
    request<{ ok: true }>("/api/settings/notifications/test", { method: "POST" }),

  /** Asks the server to fetch the body text of these threads in the background. */
  prefetch: (threadIds: number[]) =>
    request<{ ok: true }>("/api/prefetch", {
      method: "POST",
      body: JSON.stringify({ threadIds }),
    }),

  signatures: () => request<SignatureState>("/api/signatures"),

  createSignature: (input: { name: string; html: string }) =>
    request<SignatureState>("/api/signatures", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateSignature: (id: string, input: { name?: string; html?: string }) =>
    request<SignatureState>(`/api/signatures/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),

  deleteSignature: (id: string) =>
    request<SignatureState>(`/api/signatures/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  setSignatureDefault: (input: {
    accountId: string;
    kind: SignatureKind;
    signatureId: string | null;
  }) =>
    request<SignatureState>("/api/signatures/defaults", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  setSignatureBelowQuote: (belowQuote: boolean) =>
    request<SignatureState>("/api/signatures/below-quote", {
      method: "POST",
      body: JSON.stringify({ belowQuote }),
    }),

  setMicrosoftOAuth: (clientId: string) =>
    request<MicrosoftOAuthConfig>("/api/oauth/microsoft", {
      method: "POST",
      body: JSON.stringify({ clientId }),
    }),

  startMicrosoftLogin: (input: {
    mode?: "add" | "reauth";
    accountId?: string;
    displayName?: string;
    senderName?: string;
    avatar?: string;
  }) =>
    request<MicrosoftDeviceFlowStart>("/api/oauth/microsoft/start", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  pollMicrosoftLogin: (flowId: string) =>
    request<MicrosoftDeviceFlowPoll>("/api/oauth/microsoft/poll", {
      method: "POST",
      body: JSON.stringify({ flowId }),
    }),

  mailboxes: (accountId?: string) =>
    request<Mailbox[]>(
      `/api/mailboxes${accountId ? `?account=${encodeURIComponent(accountId)}` : ""}`,
    ),

  /**
   * Mark a whole scope read. No account id means the unified inbox; an
   * account id without a path means that account's inbox; account id + path
   * means one inbox or spam folder. `failures` lists the folders the server
   * could not reach, so a partial run still reports what did change.
   */
  markAllRead: (input: { accountId?: string; path?: string }) =>
    request<{
      ok: true;
      updated: number;
      failures: Array<{ accountId: string; path: string; error: Notice }>;
    }>("/api/mailboxes/read-all", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /** Creates a folder on the server, optionally under another folder. */
  createMailbox: (input: { accountId: string; name: string; parentPath?: string }) =>
    request<{ ok: true; path: string }>("/api/mailboxes", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /** Moves a folder on the server: under another folder, back up, or renamed. */
  moveMailbox: (input: {
    accountId: string;
    path: string;
    parentPath?: string | null;
    name?: string;
  }) =>
    request<{ ok: true; path: string }>("/api/mailboxes", {
      method: "PATCH",
      body: JSON.stringify(input),
    }),

  /** Removes a folder from the server, with the mail in it. */
  deleteMailbox: (accountId: string, path: string) =>
    request<{ ok: true }>(
      `/api/mailboxes?account=${encodeURIComponent(accountId)}&path=${encodeURIComponent(path)}`,
      { method: "DELETE" },
    ),

  /** The filing rules of one account. */
  rules: (accountId: string) =>
    request<{ rules: Rule[] }>(`/api/rules?account=${encodeURIComponent(accountId)}`),

  createRule: (input: {
    accountId: string;
    name?: string;
    enabled?: boolean;
    targetPath: string;
    keepInInbox?: boolean;
    conditions: RuleCondition[];
  }) =>
    request<Rule>("/api/rules", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateRule: (
    id: string,
    input: {
      name?: string;
      enabled?: boolean;
      targetPath?: string;
      keepInInbox?: boolean;
      conditions?: RuleCondition[];
    },
  ) =>
    request<Rule>(`/api/rules/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),

  deleteRule: (id: string) =>
    request<{ ok: true }>(`/api/rules/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  /** Runs a rule over the mail that is already in the inbox. */
  applyRule: (id: string) =>
    request<{ filed: number }>(`/api/rules/${encodeURIComponent(id)}/apply`, {
      method: "POST",
    }),

  threads: (params: URLSearchParams) =>
    request<{ threads: import("@shared/types").ThreadSummary[]; total: number }>(
      `/api/threads?${params.toString()}`,
    ),

  thread: (id: number) => request<ThreadDetail>(`/api/threads/${id}`),

  threadFlags: (threadId: number, patch: { isUnread?: boolean; isStarred?: boolean }) =>
    request<{ ok: true }>(`/api/threads/${threadId}/flags`, {
      method: "POST",
      body: JSON.stringify(patch),
    }),

  deleteThread: (threadId: number, options?: { permanent?: boolean }) =>
    request<{ ok: true; trashed: boolean }>(`/api/threads/${threadId}/delete`, {
      method: "POST",
      body: JSON.stringify({ permanent: Boolean(options?.permanent) }),
    }),

  /**
   * Move a conversation to another folder. `target` is a role keyword
   * (`archive`, `inbox`, `spam`, `trash`) or a folder path of the thread's
   * account. `sources` limits which copies move: folder paths or role
   * keywords; omit it to move every non-draft message of the conversation.
   */
  moveThread: (threadId: number, input: { target: string; sources?: string[] }) =>
    request<{ ok: true; moved: number; target: string }>(`/api/threads/${threadId}/move`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  moveMessage: (messageId: number, input: { target: string }) =>
    request<{ ok: true; moved: number; target: string }>(`/api/messages/${messageId}/move`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /** Apply one action to many conversations; each one reports its own outcome. */
  batchThreads: (input: {
    threadIds: number[];
    action: ThreadAction;
    target?: string;
    sources?: string[];
  }) =>
    request<{ ok: true; results: BatchThreadResult[] }>("/api/threads/batch", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /** Permanently remove every message of a Trash (or Spam) folder. */
  emptyMailbox: (input: { accountId: string; path: string }) =>
    request<{ ok: true; deleted: number }>("/api/mailboxes/empty", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /** URL of an attachment; `inline` serves it for display inside the body. */
  attachmentUrl: (id: number, options?: { inline?: boolean }) =>
    `${API_BASE}/api/attachments/${id}${options?.inline ? "?inline=1" : ""}`,

  previews: (threadIds: number[]) =>
    request<{ updates: Record<string, string> }>("/api/previews", {
      method: "POST",
      body: JSON.stringify({ threadIds }),
    }),

  translate: (input: {
    target: TranslateTarget;
    segments: string[];
    format: TranslateFormat;
  }) =>
    request<{ translations: string[]; provider: "ai" | "google" }>("/api/translate", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /** Explains selected mail text in context; needs a connected AI model. */
  explain: (input: AiExplainInput, signal?: AbortSignal) =>
    request<AiSelectionExplanation>("/api/translate/explain", {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    }),

  aiStatus: () => request<AiTranslationConfig>("/api/translate/ai"),

  /** Tests one provider, stores its key, and makes it the one in use. */
  testAi: (input: AiConfigInput) =>
    request<AiTestResult>("/api/translate/ai/test", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /** The model IDs an endpoint lists for the values typed into the form. */
  aiModels: (input: AiModelListInput) =>
    request<{ models: string[] }>("/api/translate/ai/models", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /** Turns one provider off; its configuration and key stay. */
  disableAi: (provider: AiProviderId) =>
    request<AiTranslationConfig>("/api/translate/ai/disable", {
      method: "POST",
      body: JSON.stringify({ provider }),
    }),

  /** Removes one provider's configuration and key. */
  clearAi: (provider: AiProviderId) =>
    request<AiTranslationConfig>(
      `/api/translate/ai?provider=${encodeURIComponent(provider)}`,
      { method: "DELETE" },
    ),

  body: (messageId: number) =>
    request<MessageBody>(`/api/messages/${messageId}/body`, { method: "POST" }),

  /** The messages of these conversations an export would write, named. */
  emlList: (threadIds: number[]) =>
    request<EmlExportList>("/api/threads/eml", {
      method: "POST",
      body: JSON.stringify({ threadIds }),
    }),

  /** One raw message, base64 encoded, ready to be written as .eml. */
  messageEml: (messageId: number) =>
    request<EmlContent>(`/api/messages/${messageId}/eml`, { method: "POST" }),

  /** "This is not a code": stop reading this sender's mail for codes. */
  dismissOtp: (messageId: number) =>
    request<{ ok: true }>(`/api/messages/${messageId}/otp/dismiss`, { method: "POST" }),

  /**
   * The Reply-To addresses of a message; the server reads the header from the
   * mail server when the stored copy has none. An empty list means "reply to
   * From".
   */
  replyTo: (messageId: number) =>
    request<{ replyTo: Participant[] }>(`/api/messages/${messageId}/reply-to`),

  flags: (messageId: number, patch: { isUnread?: boolean; isStarred?: boolean }) =>
    request<{ ok: true }>(`/api/messages/${messageId}/flags`, {
      method: "POST",
      body: JSON.stringify(patch),
    }),

  setShowImages: (messageId: number, show: boolean) =>
    request<{ ok: true }>(`/api/messages/${messageId}/images`, {
      method: "POST",
      body: JSON.stringify({ show }),
    }),

  deleteMessage: (messageId: number) =>
    request<{ ok: true }>(`/api/messages/${messageId}/delete`, { method: "POST" }),

  sync: (accountId: string, mailbox?: string) =>
    request<{ added: number; scanned: number }>("/api/sync", {
      method: "POST",
      body: JSON.stringify({ accountId, mailbox }),
    }),

  drafts: () => request<Draft[]>("/api/drafts"),

  draft: (id: string) =>
    request<Draft>(`/api/drafts/${encodeURIComponent(id)}`),

  saveDraft: (draft: {
    id: string;
    accountId?: string | null;
    to?: string[];
    cc?: string[];
    bcc?: string[];
    subject?: string;
    html?: string;
    text?: string;
    attachments?: OutgoingAttachment[];
    inReplyTo?: string | null;
    references?: string[];
    previousMessageId?: number | null;
  }) =>
    request<SaveDraftResult>("/api/drafts", {
      method: "POST",
      body: JSON.stringify(draft),
    }),

  deleteDraft: (id: string) =>
    request<{ ok: true }>(`/api/drafts/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  draftMessage: (messageId: number) =>
    request<DraftContent>(`/api/messages/${messageId}/draft`, { method: "POST" }),

  discardDraft: (messageId: number) =>
    request<{ ok: true }>(`/api/messages/${messageId}/discard-draft`, {
      method: "POST",
    }),

  send: (input: SendMessageInput) =>
    request<SendMessageResult>("/api/send", {
      method: "POST",
      body: JSON.stringify(input),
    }),
};

/**
 * Reports whether the window is visible to the Bun sidecar. The sidecar uses
 * it for the idle reclamation tiers (drop byte caches, then close IMAP
 * connections) and restores sync as soon as the window is shown again.
 *
 * `keepalive` matters: the call is usually made right as the window hides,
 * and the renderer may be suspended before a normal fetch would finish.
 */
export function reportAppVisibility(visible: boolean): void {
  void fetch(`${API_BASE}/api/app-state`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ visible }),
    cache: "no-store",
    keepalive: true,
  }).catch(() => {
    // Visibility reporting is opportunistic: the sidecar also treats any API
    // request as activity and falls back to request-based idle detection.
  });
}

export interface ServerEvent {
  type: string;
  accountId?: string;
  threadId?: number;
  /** A thread event caused by a flag change should not auto-mark it read. */
  origin?: "flags";
  added?: number;
  status?: Account["status"];
  update?: UpdateSnapshot;
}

export function subscribeEvents(
  onEvent: (event: ServerEvent) => void,
  onState?: (state: "open" | "error") => void,
): () => void {
  const source = new EventSource(`${API_BASE}/api/events`);
  source.onopen = () => onState?.("open");
  source.onerror = () => onState?.("error");
  source.onmessage = (event) => {
    try {
      onEvent(JSON.parse(event.data) as ServerEvent);
    } catch {
      // ignore malformed events
    }
  };
  return () => source.close();
}
