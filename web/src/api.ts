import type {
  Account,
  CreateAccountInput,
  Draft,
  Mailbox,
  MessageBody,
  OutgoingAttachment,
  SendMessageInput,
  SendMessageResult,
  ThreadDetail,
} from "@shared/types";

export function isTauri(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window ||
      window.location.protocol === "tauri:" ||
      window.location.hostname === "tauri.localhost")
  );
}

export const API_BASE: string =
  (import.meta.env.VITE_API_BASE as string | undefined) ??
  (isTauri() ? "http://127.0.0.1:43117" : "");

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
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
    const message =
      payload && typeof payload === "object" && "error" in payload
        ? String((payload as { error: unknown }).error)
        : `请求失败 (${response.status})`;
    throw new Error(message);
  }
  return payload as T;
}

export const api = {
  accounts: () => request<Account[]>("/api/accounts"),

  createAccount: (input: CreateAccountInput) =>
    request<Account>("/api/accounts", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  deleteAccount: (id: string) =>
    request<{ ok: true }>(`/api/accounts/${id}`, { method: "DELETE" }),

  setAccountDisplayName: (id: string, displayName: string) =>
    request<Account>(`/api/accounts/${id}/name`, {
      method: "POST",
      body: JSON.stringify({ displayName }),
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

  mailboxes: (accountId?: string) =>
    request<Mailbox[]>(
      `/api/mailboxes${accountId ? `?account=${encodeURIComponent(accountId)}` : ""}`,
    ),

  threads: (params: URLSearchParams) =>
    request<{ threads: import("@shared/types").ThreadSummary[]; total: number }>(
      `/api/threads?${params.toString()}`,
    ),

  thread: (id: number) => request<ThreadDetail>(`/api/threads/${id}`),

  previews: (threadIds: number[]) =>
    request<{ updates: Record<string, string> }>("/api/previews", {
      method: "POST",
      body: JSON.stringify({ threadIds }),
    }),

  body: (messageId: number) =>
    request<MessageBody>(`/api/messages/${messageId}/body`, { method: "POST" }),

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
  }) =>
    request<{ ok: true; id: string }>("/api/drafts", {
      method: "POST",
      body: JSON.stringify(draft),
    }),

  deleteDraft: (id: string) =>
    request<{ ok: true }>(`/api/drafts/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  send: (input: SendMessageInput) =>
    request<SendMessageResult>("/api/send", {
      method: "POST",
      body: JSON.stringify(input),
    }),
};

export interface ServerEvent {
  type: string;
  accountId?: string;
  threadId?: number;
  added?: number;
  status?: Account["status"];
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