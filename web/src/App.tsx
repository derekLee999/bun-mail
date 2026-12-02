import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Account,
  Mailbox,
  MessageBody,
  MessageDetail,
  ThreadDetail,
  ThreadSummary,
} from "@shared/types";
import { api, subscribeEvents } from "./api.ts";
import Sidebar from "./components/Sidebar.tsx";
import ThreadList from "./components/ThreadList.tsx";
import Reader from "./components/Reader.tsx";
import AddAccountModal from "./components/AddAccountModal.tsx";
import Composer, { type ComposerSeed } from "./components/Composer.tsx";
import ReauthModal from "./components/ReauthModal.tsx";
import {
  MailIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  CloseIcon,
} from "./components/Icons.tsx";
import { sameSelection, type Selection } from "./types.ts";
import { mailboxDisplayName } from "./lib/format.ts";
import { copyText } from "./lib/clipboard.ts";

const PAGE_SIZE = 50;

function selectionTitle(
  selection: Selection,
  accounts: Account[],
  mailboxes: Mailbox[],
  query: string,
): string {
  if (query.trim()) return `搜索：${query.trim()}`;
  if (selection.kind === "unified") return "统一收件箱";
  if (selection.kind === "sent") return "已发送";
  if (selection.kind === "account") {
    return accounts.find((account) => account.id === selection.accountId)?.email ?? "账号";
  }
  const mailbox = mailboxes.find(
    (box) => box.accountId === selection.accountId && box.path === selection.path,
  );
  return mailbox ? mailboxDisplayName(mailbox) : "文件夹";
}

function selectionAccountId(selection: Selection): string | null {
  return "accountId" in selection ? selection.accountId : null;
}

export default function App() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([]);
  const [selection, setSelection] = useState<Selection>({ kind: "unified" });
  const [query, setQuery] = useState("");
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [selectedThreadId, setSelectedThreadId] = useState<number | null>(null);
  const [detail, setDetail] = useState<ThreadDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [bodies, setBodies] = useState<Record<number, MessageBody>>({});
  const [bodyLoading, setBodyLoading] = useState<Record<number, boolean>>({});
  const [addOpen, setAddOpen] = useState(false);
  const [composer, setComposer] = useState<ComposerSeed | null>(null);
  const [reauthAccount, setReauthAccount] = useState<Account | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);

  const searchRef = useRef<HTMLInputElement | null>(null);
  const selectionRef = useRef(selection);
  const queryRef = useRef(query);
  const threadsRef = useRef(threads);
  const selectedRef = useRef(selectedThreadId);
  const syncedMailboxes = useRef(new Set<string>());
  const previewRequested = useRef(new Set<number>());
  const threadsReq = useRef(0);
  const detailReq = useRef(0);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  selectionRef.current = selection;
  queryRef.current = query;
  threadsRef.current = threads;
  selectedRef.current = selectedThreadId;

  const showToast = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  const refreshAccounts = useCallback(async (): Promise<boolean> => {
    try {
      const list = await api.accounts();
      setAccounts(list);
      setBackendError(null);
      return true;
    } catch (error) {
      setBackendError(error instanceof Error ? error.message : String(error));
      return false;
    }
  }, []);

  const refreshMailboxes = useCallback(async () => {
    try {
      const list = await api.mailboxes();
      setMailboxes(list);
    } catch {
      // backend banner is handled by accounts
    }
  }, []);

  const buildParams = useCallback((append: boolean) => {
    const current = selectionRef.current;
    const params = new URLSearchParams();
    params.set("limit", String(PAGE_SIZE));
    params.set("offset", String(append ? threadsRef.current.length : 0));

    const q = queryRef.current.trim();
    if (q) {
      params.set("q", q);
    } else if (current.kind === "account") {
      params.set("account", current.accountId);
    } else if (current.kind === "mailbox") {
      params.set("account", current.accountId);
      params.set("mailbox", current.path);
    } else if (current.kind === "sent") {
      params.set("view", "sent");
    }
    return params;
  }, []);

  const refreshThreads = useCallback(
    async (append = false) => {
      const requestId = ++threadsReq.current;
      setThreadsLoading(true);
      try {
        const result = await api.threads(buildParams(append));
        if (requestId !== threadsReq.current) return;
        setThreads((previous) => (append ? [...previous, ...result.threads] : result.threads));
        setTotal(result.total);
        setBackendError(null);

        const candidates = result.threads
          .filter(
            (thread) =>
              !thread.snippet &&
              thread.latestMessageId &&
              !previewRequested.current.has(thread.id),
          )
          .slice(0, 60);
        if (candidates.length) {
          for (const thread of candidates) previewRequested.current.add(thread.id);
          void api
            .previews(candidates.map((thread) => thread.id))
            .then(({ updates }) => {
              setThreads((previous) =>
                previous.map((thread) =>
                  updates[thread.id] ? { ...thread, snippet: updates[thread.id] } : thread,
                ),
              );
              // A preview that could not be extracted is kept in the requested
              // set so an unrelated refresh does not hammer IMAP for it again.
              void updates;
            })
            .catch(() => {
              for (const thread of candidates) previewRequested.current.delete(thread.id);
            });
        }
      } catch (error) {
        if (requestId === threadsReq.current) {
          showToast(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (requestId === threadsReq.current) setThreadsLoading(false);
      }
    },
    [buildParams, showToast],
  );

  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => {
      void refreshThreads(false);
      void refreshMailboxes();
    }, 400);
  }, [refreshMailboxes, refreshThreads]);

  const markThreadRead = useCallback((thread: ThreadDetail) => {
    const unread = thread.messages.filter((message) => message.isUnread);
    if (!unread.length) return;
    void Promise.allSettled(
      unread.map((message) => api.flags(message.id, { isUnread: false })),
    ).then(() => {
      void refreshMailboxes();
    });
    const unreadIds = new Set(unread.map((message) => message.id));
    setDetail((previous) =>
      previous
        ? {
            thread: { ...previous.thread, hasUnread: false },
            messages: previous.messages.map((message) =>
              unreadIds.has(message.id) ? { ...message, isUnread: false } : message,
            ),
          }
        : previous,
    );
    setThreads((previous) =>
      previous.map((item) =>
        item.id === thread.thread.id ? { ...item, hasUnread: false } : item,
      ),
    );
  }, [refreshMailboxes]);

  const loadThread = useCallback(
    async (threadId: number) => {
      const requestId = ++detailReq.current;
      setDetailLoading(true);
      try {
        const result = await api.thread(threadId);
        if (requestId !== detailReq.current) return;
        setDetail(result);
        setBodies({});
        setBodyLoading({});
        markThreadRead(result);
      } catch (error) {
        if (requestId === detailReq.current) {
          showToast(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (requestId === detailReq.current) setDetailLoading(false);
      }
    },
    [markThreadRead, showToast],
  );

  const loadBody = useCallback(
    async (messageId: number) => {
      if (bodies[messageId] || bodyLoading[messageId]) return;
      setBodyLoading((previous) => ({ ...previous, [messageId]: true }));
      try {
        const body = await api.body(messageId);
        setBodies((previous) => ({ ...previous, [messageId]: body }));
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error));
      } finally {
        setBodyLoading((previous) => {
          const next = { ...previous };
          delete next[messageId];
          return next;
        });
      }
    },
    [bodies, bodyLoading, showToast],
  );

  const updateMessage = useCallback((messageId: number, patch: Partial<MessageDetail>) => {
    setDetail((previous) =>
      previous
        ? {
            ...previous,
            messages: previous.messages.map((message) =>
              message.id === messageId ? { ...message, ...patch } : message,
            ),
          }
        : previous,
    );
  }, []);

  const toggleStar = useCallback(
    async (message: MessageDetail) => {
      const nextValue = !message.isStarred;
      updateMessage(message.id, { isStarred: nextValue });
      try {
        await api.flags(message.id, { isStarred: nextValue });
        scheduleRefresh();
      } catch (error) {
        updateMessage(message.id, { isStarred: message.isStarred });
        showToast(error instanceof Error ? error.message : String(error));
      }
    },
    [scheduleRefresh, showToast, updateMessage],
  );

  const toggleUnread = useCallback(
    async (message: MessageDetail) => {
      const nextValue = !message.isUnread;
      updateMessage(message.id, { isUnread: nextValue });
      try {
        await api.flags(message.id, { isUnread: nextValue });
        scheduleRefresh();
      } catch (error) {
        updateMessage(message.id, { isUnread: message.isUnread });
        showToast(error instanceof Error ? error.message : String(error));
      }
    },
    [scheduleRefresh, showToast, updateMessage],
  );

  const deleteMessage = useCallback(
    async (message: MessageDetail) => {
      if (!window.confirm("删除这封邮件？它会移动到垃圾箱。")) return;
      try {
        await api.deleteMessage(message.id);
        showToast("邮件已删除");
        setSelectedThreadId(null);
        setDetail(null);
        scheduleRefresh();
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error));
      }
    },
    [scheduleRefresh, showToast],
  );

  const enableImages = useCallback(
    (message: MessageDetail) => {
      updateMessage(message.id, { showImages: true });
      void api.setShowImages(message.id, true).catch((error) => {
        showToast(error instanceof Error ? error.message : String(error));
      });
    },
    [showToast, updateMessage],
  );

  const replyTo = useCallback(
    (message: MessageDetail) => {
      const body = bodies[message.id];
      const quoted = (body?.text || body?.html?.replace(/<[^>]+>/g, " ") || "").trim();
      setComposer({
        accountId: message.accountId,
        to: message.from.address,
        subject: /^re:/i.test(message.subject) ? message.subject : `Re: ${message.subject}`,
        body: `\n\n\n-------- 原邮件 --------\n${quoted.slice(0, 2000)}`,
      });
    },
    [bodies],
  );

  const addAccount = useCallback(() => setAddOpen(true), []);

  const handleAccountAdded = useCallback(
    async (account: Account) => {
      await refreshAccounts();
      await refreshMailboxes();
      setSelection({ kind: "account", accountId: account.id });
      showToast(`已添加 ${account.email}`);
    },
    [refreshAccounts, refreshMailboxes, showToast],
  );

  const reconnect = useCallback(
    async (account: Account) => {
      try {
        await api.reconnect(account.id);
        showToast(`正在重新连接 ${account.email}`);
        setTimeout(() => void refreshAccounts(), 800);
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error));
      }
    },
    [refreshAccounts, showToast],
  );

  const copyAccountAddress = useCallback(
    async (account: Account) => {
      const copied = await copyText(account.email);
      showToast(copied ? `已复制 ${account.email}` : "复制失败，请手动选择账号地址");
    },
    [showToast],
  );

  const removeAccount = useCallback(
    async (account: Account) => {
      if (!window.confirm(`移除 ${account.email}？本地缓存的邮件也会删除。`)) return;
      try {
        await api.deleteAccount(account.id);
        await refreshAccounts();
        await refreshMailboxes();
        setSelection({ kind: "unified" });
        setSelectedThreadId(null);
        setDetail(null);
        showToast(`已移除 ${account.email}`);
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error));
      }
    },
    [refreshAccounts, refreshMailboxes, showToast],
  );

  // initial load
  // The debug shell starts the Bun sidecar next to the webview, so the first
  // API calls can race the backend. Retry until it is reachable instead of
  // leaving the empty "无法连接本地服务" state on screen.
  useEffect(() => {
    let cancelled = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const boot = async () => {
      const ready = await refreshAccounts();
      if (cancelled) return;
      if (!ready) {
        if (attempt < 60) {
          attempt += 1;
          timer = setTimeout(() => void boot(), 500);
        }
        return;
      }
      void refreshMailboxes();
      void refreshThreads(false);
    };

    void boot();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [refreshAccounts, refreshMailboxes, refreshThreads]);

  // lazily sync non-INBOX folders the first time they are opened
  useEffect(() => {
    if (selection.kind !== "mailbox" || selection.role === "inbox") return;
    const key = `${selection.accountId}:${selection.path}`;
    if (syncedMailboxes.current.has(key)) return;
    syncedMailboxes.current.add(key);
    void api
      .sync(selection.accountId, selection.path)
      .then(() => {
        void refreshMailboxes();
        void refreshThreads(false);
      })
      .catch((error) => {
        syncedMailboxes.current.delete(key);
        showToast(error instanceof Error ? error.message : String(error));
      });
  }, [selection, refreshMailboxes, refreshThreads, showToast]);

  // poll account statuses as a fallback for missed SSE events
  useEffect(() => {
    const timer = setInterval(() => {
      void refreshAccounts();
    }, 15_000);
    return () => clearInterval(timer);
  }, [refreshAccounts]);

  // selection / query changes reload the list
  useEffect(() => {
    setSelectedThreadId(null);
    setDetail(null);
    previewRequested.current.clear();
    const timer = setTimeout(() => void refreshThreads(false), query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [selection, query, refreshThreads]);

  // load the selected thread
  useEffect(() => {
    if (selectedThreadId == null) {
      setDetail(null);
      return;
    }
    void loadThread(selectedThreadId);
  }, [selectedThreadId, loadThread]);

  // live events
  useEffect(() => {
    const unsubscribe = subscribeEvents((event) => {
      if (event.type === "status" && event.accountId && event.status) {
        setAccounts((previous) =>
          previous.map((account) =>
            account.id === event.accountId ? { ...account, status: event.status! } : account,
          ),
        );
      } else if (event.type === "mail" || event.type === "thread") {
        scheduleRefresh();
      }
    });
    return unsubscribe;
  }, [scheduleRefresh]);

  // WKWebView's native menu would otherwise appear on top of the email
  // selection menu; suppress it only inside the message body.
  useEffect(() => {
    const suppressEmailNativeMenu = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(".mail-html, .mail-text")) event.preventDefault();
    };
    window.addEventListener("contextmenu", suppressEmailNativeMenu, true);
    return () =>
      window.removeEventListener("contextmenu", suppressEmailNativeMenu, true);
  }, []);

  // keyboard shortcuts
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (event.key === "Escape") {
        setComposer(null);
        setAddOpen(false);
        setReauthAccount(null);
        return;
      }
      if (typing) return;

      if (event.key === "/") {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (event.key === "c") {
        event.preventDefault();
        setComposer({
          accountId: selectionAccountId(selectionRef.current) ?? accounts[0]?.id ?? null,
        });
        return;
      }
      if (event.key === "j" || event.key === "k") {
        const list = threadsRef.current;
        if (!list.length) return;
        event.preventDefault();
        const index = list.findIndex((thread) => thread.id === selectedRef.current);
        const nextIndex =
          event.key === "j"
            ? Math.min(list.length - 1, index + 1)
            : Math.max(0, index <= 0 ? 0 : index - 1);
        setSelectedThreadId(list[nextIndex].id);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [accounts]);

  const title = useMemo(
    () => selectionTitle(selection, accounts, mailboxes, query),
    [accounts, mailboxes, query, selection],
  );

  const emptyTitle = query.trim()
    ? "没有匹配的邮件"
    : selection.kind === "unified"
      ? "收件箱是空的"
      : "这里还没有邮件";
  const emptyHint = query.trim()
    ? "换个关键词试试。"
    : "新邮件会在后台自动同步到这里。";

  const showAccount = selection.kind === "unified" || selection.kind === "sent";

  return (
    <div className="app">
      <div className="titlebar-drag" data-tauri-drag-region aria-hidden="true" />
      <Sidebar
        accounts={accounts}
        mailboxes={mailboxes}
        selection={selection}
        onSelect={setSelection}
        onAddAccount={addAccount}
        onReconnect={(account) => void reconnect(account)}
        onRemove={(account) => void removeAccount(account)}
        onReauth={(account) => setReauthAccount(account)}
        onCopyAccount={(account) => void copyAccountAddress(account)}
      />

      <main className="list-pane">
        <header className="list-toolbar" data-tauri-drag-region="deep">
          <div className="list-title-row">
            <h2>{title}</h2>
            <div className="list-tools">
              <button
                className="icon-button"
                title="刷新"
                onClick={() => void refreshThreads(false)}
              >
                <RefreshIcon size={17} />
              </button>
              <button
                className="icon-button"
                title="写邮件 (c)"
                onClick={() =>
                  setComposer({
                    accountId:
                      selectionAccountId(selection) ?? accounts[0]?.id ?? null,
                  })
                }
              >
                <PlusIcon size={18} />
              </button>
            </div>
          </div>

          <div className="search-box">
            <SearchIcon size={16} />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索邮件（/ 聚焦）"
              spellCheck={false}
            />
            {query && (
              <button className="icon-button small" onClick={() => setQuery("")} title="清除">
                <CloseIcon size={14} />
              </button>
            )}
          </div>

          {backendError && (
            <div className="backend-error">
              无法连接本地服务：{backendError}
              <button className="link" onClick={() => void refreshAccounts()}>
                重试
              </button>
            </div>
          )}
        </header>

        <ThreadList
          threads={threads}
          total={total}
          loading={threadsLoading}
          selectedId={selectedThreadId}
          showAccount={showAccount}
          onSelect={setSelectedThreadId}
          onLoadMore={() => void refreshThreads(true)}
          emptyTitle={emptyTitle}
          emptyHint={emptyHint}
        />
      </main>

      {accounts.length === 0 ? (
        <section className="reader welcome">
          <div className="welcome-card">
            <div className="welcome-mark">
              <MailIcon size={30} />
            </div>
            <h1>你的本地邮箱</h1>
            <p>
              多账号收信、离线可读、全文搜索。v1 只做收信，发信入口已保留。
            </p>
            <div className="welcome-providers">
              <span>Gmail</span>
              <span>QQ 邮箱</span>
              <span>163 邮箱</span>
            </div>
            <button className="primary large" onClick={addAccount}>
              <PlusIcon size={17} /> 添加邮箱账号
            </button>
            <small>凭据保存在 macOS 钥匙串；邮件只缓存在本机。</small>
          </div>
        </section>
      ) : (
        <Reader
          detail={detail}
          loading={detailLoading}
          bodies={bodies}
          bodyLoading={bodyLoading}
          onLoadBody={(messageId) => void loadBody(messageId)}
          onToggleStar={(message) => void toggleStar(message)}
          onToggleUnread={(message) => void toggleUnread(message)}
          onDelete={(message) => void deleteMessage(message)}
          onReply={replyTo}
          onEnableImages={enableImages}
        />
      )}

      <AddAccountModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onAdded={(account) => void handleAccountAdded(account)}
      />

      <Composer seed={composer} accounts={accounts} onClose={() => setComposer(null)} />

      {reauthAccount && (
        <ReauthModal
          account={reauthAccount}
          onClose={() => setReauthAccount(null)}
          onDone={() => {
            const email = reauthAccount.email;
            setReauthAccount(null);
            void refreshAccounts();
            showToast(`已更新 ${email} 的授权码，正在重新连接`);
          }}
        />
      )}

      {toast && (
        <div className="toast" onClick={() => setToast(null)}>
          {toast}
        </div>
      )}
    </div>
  );
}