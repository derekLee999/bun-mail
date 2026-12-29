import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { MAX_BATCH_THREADS } from "@shared/types";
import type {
  Account,
  Mailbox,
  MessageBody,
  MessageDetail,
  OutgoingAttachment,
  ThreadDetail,
  ThreadSummary,
} from "@shared/types";
import { api, reportAppVisibility, subscribeEvents } from "./api.ts";
import Sidebar from "./components/Sidebar.tsx";
import ThreadList from "./components/ThreadList.tsx";
import Reader from "./components/Reader.tsx";
import ListResizer from "./components/ListResizer.tsx";
import AddAccountModal from "./components/AddAccountModal.tsx";
import Composer, { type ComposerSeed } from "./components/Composer.tsx";
import ReauthModal from "./components/ReauthModal.tsx";
import RenameAccountModal from "./components/RenameAccountModal.tsx";
import SettingsModal, { type SettingsSection } from "./components/SettingsModal.tsx";
import ExportAccountsModal from "./components/ExportAccountsModal.tsx";
import ImportAccountsModal from "./components/ImportAccountsModal.tsx";
import UpdateStatus from "./components/UpdateStatus.tsx";
import TooltipLayer from "./components/TooltipLayer.tsx";
import Toast from "./components/Toast.tsx";
import appIcon from "./assets/app-icon.png";
import {
  PlusIcon,
  SearchIcon,
  CloseIcon,
  ArchiveIcon,
  FolderIcon,
  InboxIcon,
  MailIcon,
  MailCheckIcon,
  MailOpenIcon,
  SpamIcon,
  StarIcon,
  TrashIcon,
} from "./components/Icons.tsx";
import { sameSelection, type Selection } from "./types.ts";
import {
  clearListWidth,
  clampListWidth,
  defaultListWidth,
  listWidthBounds,
  loadListWidth,
  readerMinWidth,
  saveListWidth,
} from "./lib/list-layout.ts";
import { fullDate, joinNames, mailboxDisplayName, personLabel } from "./lib/format.ts";
import { describeError, noticeText } from "./lib/errors.ts";
import { currentLocale } from "./lib/locale.ts";
import { i18n } from "./i18n.ts";
import { useCurrentLocale, useLocalePreference } from "./lib/useLocale.ts";
import { copyText } from "./lib/clipboard.ts";
import { useModalFocus } from "./lib/modal-focus.ts";
import { pickAccountsFile, type PickedAccountsFile } from "./lib/accounts-file.ts";
import {
  escapeHtml,
  forwardQuoteLines,
  replyRecipients,
  replySubject,
  type ComposeMode,
} from "./lib/compose.ts";
import {
  bytesToBase64,
  fitsAttachment,
  planForwardAttachments,
} from "./lib/attachments.ts";
import { capSelection, pruneSelection, rangeIds, toggleSelection } from "./lib/selection.ts";
import { runEmlExport } from "./lib/eml.ts";
import { moveFolderSections } from "./lib/folder-tree.ts";
import {
  batchSummary,
  batchToast,
  listActionRequest,
  moveFolderOptions,
  moveSources,
  viewFolderPaths,
  type ListAction,
} from "./lib/thread-actions.ts";
import MoveMenu, { type MoveFolderGroup } from "./lib/move-menu.tsx";
import { threadNeedsTranslation } from "./lib/translate/language.ts";
import {
  loadTranslateTarget,
  saveTranslateTarget,
} from "./lib/translate/settings.ts";
import { clearClientTranslationCache } from "./lib/translate/client.ts";
import { useThemePreference } from "./lib/useTheme.ts";
import { shellVisibility, setReloadGuard, requestNotificationPermission } from "./lib/native.ts";
import {
  EMPTY_SCROLL,
  loadSnapshot,
  saveSnapshot,
  scrollSlotFor,
  type ScrollPositions,
  type UiSnapshot,
} from "./lib/session.ts";
import type { TranslateTarget } from "@shared/translate";
import type { AccountImportResult } from "@shared/bmail";
import type { Locale } from "@shared/i18n/index.ts";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

const PAGE_SIZE = 50;
/** How many threads of the visible page ask for their body text ahead of time. */
const PREFETCH_PAGE_SIZE = 30;
const LIST_FILTER_KEY = "bunmail.listFilter";
/** Earlier builds stored this boolean; it still seeds the first filter. */
const UNREAD_ONLY_KEY = "bunmail.unreadOnly";

/** Which threads the list shows. The toolbar button toggles between them. */
type ListFilter = "all" | "unread";

const NEXT_LIST_FILTER: Record<ListFilter, ListFilter> = {
  all: "unread",
  unread: "all",
};

/** i18n keys; the toolbar phrases them. */
const LIST_FILTER_LABEL: Record<ListFilter, string> = {
  all: "app.filter.all",
  unread: "app.filter.unread",
};

/**
 * UI state left behind by the previous renderer. The Rust shell reloads a
 * background webview after a long absence to give WebKit's memory back; the
 * snapshot lets the fresh page reopen the same mailbox, conversation and
 * reading position. A relaunch starts with an empty sessionStorage and
 * therefore keeps the default inbox.
 */
const bootSession = loadSnapshot();

interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  resolve: (confirmed: boolean) => void;
}

function loadListFilter(): ListFilter {
  try {
    const stored = localStorage.getItem(LIST_FILTER_KEY);
    if (stored === "unread") return stored;
    if (!stored && localStorage.getItem(UNREAD_ONLY_KEY) === "1") return "unread";
    return "all";
  } catch {
    return "all";
  }
}

function selectionTitle(
  selection: Selection,
  accounts: Account[],
  mailboxes: Mailbox[],
  query: string,
  t: TFunction,
  locale: Locale,
): string {
  if (query.trim()) return t("app.title.search", { query: query.trim() });
  if (selection.kind === "unified") return t("app.title.unified");
  if (selection.kind === "sent") return t("app.title.sent");
  if (selection.kind === "flagged") return t("app.title.flagged");
  if (selection.kind === "account") {
    // An account selection is its inbox; the title shows the account's
    // display name rather than the raw address.
    return (
      accounts.find((account) => account.id === selection.accountId)?.displayName ??
      t("app.title.inbox")
    );
  }
  const mailbox = mailboxes.find(
    (box) => box.accountId === selection.accountId && box.path === selection.path,
  );
  if (!mailbox) return t("app.title.folder");
  if (mailbox.role === "inbox") {
    return (
      accounts.find((account) => account.id === selection.accountId)?.displayName ??
      mailboxDisplayName(mailbox, locale)
    );
  }
  return mailboxDisplayName(mailbox, locale);
}

function selectionAccountId(selection: Selection): string | null {
  return "accountId" in selection ? selection.accountId : null;
}

/** Plain text of a message body for a quote, trimmed to a sane length. */
function quotedText(body: MessageBody | undefined): string {
  return (
    body?.text ||
    body?.html?.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ") ||
    ""
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 4000);
}

export default function App() {
  const { t } = useTranslation();
  const locale = useCurrentLocale();
  const { localePreference, changeLocalePreference } = useLocalePreference();
  const { themePreference, changeThemePreference } = useThemePreference();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([]);
  const [selection, setSelection] = useState<Selection>(
    () => bootSession?.selection ?? { kind: "unified" },
  );
  const [query, setQuery] = useState("");
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [selectedThreadId, setSelectedThreadId] = useState<number | null>(
    () => bootSession?.threadId ?? null,
  );
  const [detail, setDetail] = useState<ThreadDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [bodies, setBodies] = useState<Record<number, MessageBody>>({});
  const [bodyLoading, setBodyLoading] = useState<Record<number, boolean>>({});
  const [bodyErrors, setBodyErrors] = useState<Record<number, string>>({});
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [composer, setComposer] = useState<ComposerSeed | null>(null);
  const [openingDraft, setOpeningDraft] = useState(false);
  const [reauthAccount, setReauthAccount] = useState<Account | null>(null);
  const [renameAccount, setRenameAccount] = useState<Account | null>(null);
  const [listFilter, setListFilter] = useState<ListFilter>(loadListFilter);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [translateTarget, setTranslateTarget] = useState<TranslateTarget>(loadTranslateTarget);
  const [translatedThreads, setTranslatedThreads] = useState<Set<number>>(() => new Set());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("appearance");
  /** True when an AI provider is active and verified; Explain needs one. */
  const [aiAvailable, setAiAvailable] = useState(false);
  const refreshAiAvailability = useCallback(async () => {
    try {
      const status = await api.aiStatus();
      const active = status.providers.find((provider) => provider.id === status.active);
      setAiAvailable(Boolean(active?.verified));
    } catch {
      // A sidecar that is still starting will answer on the next refresh.
      setAiAvailable(false);
    }
  }, []);
  const openSettings = useCallback((section: SettingsSection = "appearance") => {
    setSettingsSection(section);
    setSettingsOpen(true);
  }, []);
  const [exportOpen, setExportOpen] = useState(false);
  const [importFile, setImportFile] = useState<PickedAccountsFile | null>(null);
  const [translationRevision, setTranslationRevision] = useState(0);
  /** Rows picked for a batch action, and the row a Shift+click range starts from. */
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [anchorId, setAnchorId] = useState<number | null>(null);
  /** Folder list opened by "Move to…" in the batch bar or a row menu. */
  const [moveMenu, setMoveMenu] = useState<{
    threadIds: number[];
    x: number;
    y: number;
  } | null>(null);
  const [emptyingTrash, setEmptyingTrash] = useState(false);
  // The reader divider remembers a user-picked width; `null` means the CSS
  // default for the current window size.
  const [storedListWidth, setStoredListWidth] = useState<number | null>(loadListWidth);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  // `ready` is false until the shell reports that the window is in use. A
  // renderer reloaded in the background boots behind the scenes and defers
  // all fetching until the user is actually looking at it.
  const [ready, setReady] = useState(false);

  const searchRef = useRef<HTMLInputElement | null>(null);
  const listPaneRef = useRef<HTMLElement | null>(null);
  /** "Move to…" button of the batch bar, to place the folder list under it. */
  const batchMoveRef = useRef<HTMLButtonElement | null>(null);
  const selectionRef = useRef(selection);
  const queryRef = useRef(query);
  const listFilterRef = useRef(listFilter);
  const threadsRef = useRef(threads);
  const selectedRef = useRef(selectedThreadId);
  const anchorRef = useRef(anchorId);
  const selectedIdsRef = useRef(selectedIds);
  const bodiesRef = useRef(bodies);
  const bodyLoadingRef = useRef(bodyLoading);
  const bodyErrorsRef = useRef(bodyErrors);
  const syncedMailboxes = useRef(new Set<string>());
  const previewRequested = useRef(new Set<number>());
  /** Latest message ids whose body text was already asked for. */
  const prefetchRequested = useRef(new Set<number>());
  /** A reply / forward is being prepared (forward downloads attachments). */
  const openingComposeRef = useRef(false);
  const threadsReq = useRef(0);
  const detailReq = useRef(0);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const confirmRef = useRef<ConfirmRequest | null>(null);
  const confirmOverlayRef = useRef<HTMLDivElement>(null);
  useModalFocus(confirmOverlayRef, confirmRequest !== null);
  const readyRef = useRef(false);
  /** Mirrors the last native in-use state, so polling pauses in the background. */
  const windowInUseRef = useRef(false);
  const scrollRef = useRef<ScrollPositions>({
    ...(bootSession?.scroll ?? EMPTY_SCROLL),
  });
  const restoredScrollRef = useRef({ sidebar: false, list: false, reader: false });
  const listInitializedRef = useRef(false);
  const sessionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  selectionRef.current = selection;
  queryRef.current = query;
  listFilterRef.current = listFilter;
  threadsRef.current = threads;
  selectedRef.current = selectedThreadId;
  anchorRef.current = anchorId;
  selectedIdsRef.current = selectedIds;
  // The body states are read by the loader through refs, so that it keeps
  // one identity for its whole life. A changing identity would restart the
  // effect of every message card in the reader on each arriving body.
  bodiesRef.current = bodies;
  bodyLoadingRef.current = bodyLoading;
  bodyErrorsRef.current = bodyErrors;

  const showToast = useCallback((message: string) => {
    setToast(message);
  }, []);

  // ------------------------------------------------------- list selection
  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setAnchorId(null);
  }, []);

  /** Plain click: open the conversation and drop the multi-selection. */
  const openThread = useCallback((id: number) => {
    setSelectedThreadId(id);
    setSelectedIds(new Set());
    // The opened row becomes the anchor, so a following Shift+click can
    // select a range that starts at it.
    setAnchorId(id);
  }, []);

  const overBudgetToast = useCallback(() => {
    showToast(i18n.t("app.batch.overLimit", { max: MAX_BATCH_THREADS }));
  }, [showToast]);

  /** ⌘/Ctrl+click or the row checkbox: toggle one row, which becomes the anchor. */
  const toggleRow = useCallback(
    (id: number) => {
      const previous = selectedIdsRef.current;
      if (!previous.has(id) && previous.size >= MAX_BATCH_THREADS) {
        overBudgetToast();
        return;
      }
      setSelectedIds(toggleSelection(previous, id));
      setAnchorId(id);
    },
    [overBudgetToast],
  );

  /** Shift+click: the rows from the anchor to this one replace the selection. */
  const selectRange = useCallback(
    (id: number) => {
      const order = threadsRef.current.map((thread) => thread.id);
      const range = rangeIds(order, anchorRef.current, id);
      if (!range.length) return;
      const fitted = capSelection(range, MAX_BATCH_THREADS);
      if (fitted.dropped > 0) overBudgetToast();
      setSelectedIds(new Set(fitted.ids));
      setAnchorId((current) =>
        current != null && order.includes(current) ? current : id,
      );
    },
    [overBudgetToast],
  );

  /** "Select this page": every row the list has loaded so far, up to the ceiling. */
  const selectAllVisible = useCallback(() => {
    const order = threadsRef.current.map((thread) => thread.id);
    const fitted = capSelection(order, MAX_BATCH_THREADS);
    if (fitted.dropped > 0) overBudgetToast();
    setSelectedIds(new Set(fitted.ids));
    setAnchorId(fitted.ids[0] ?? null);
  }, [overBudgetToast]);

  // A refresh can remove rows: a selected row that is gone must not stay in
  // the batch, and neither must a stale range anchor.
  useEffect(() => {
    const visible = threads.map((thread) => thread.id);
    setSelectedIds((previous) => pruneSelection(previous, visible));
    setAnchorId((current) =>
      current != null && visible.includes(current) ? current : null,
    );
  }, [threads]);

  // A different folder or search shows other conversations entirely.
  useEffect(() => {
    clearSelection();
  }, [selection, query, clearSelection]);

  // The Drafts folder swaps the reader actions for "write" and "delete":
  // replies, stars and translation do not apply to a draft.
  const draftMode = selection.kind === "mailbox" && selection.role === "drafts";
  // In the Trash folder delete becomes permanent and needs a confirmation.
  const trashMode = selection.kind === "mailbox" && selection.role === "trash";
  // In the Spam folder the junk action turns into "not junk".
  const spamMode = selection.kind === "mailbox" && selection.role === "spam";
  // "Move to Inbox" belongs to Trash; the Spam view already offers
  // "Not junk", which does the same thing.
  const showRestore = trashMode;
  const searchActive = query.trim().length > 0;

  // Whether the open thread should offer translation. This runs on subjects
  // and snippets that are already loaded, not on the bodies.
  const translateOffered = useMemo(
    () => (detail ? threadNeedsTranslation(detail, translateTarget) : false),
    [detail, translateTarget],
  );
  const currentThreadId = detail?.thread.id ?? null;
  const threadTranslated =
    currentThreadId !== null && translatedThreads.has(currentThreadId);

  const toggleTranslation = useCallback(() => {
    const threadId = detail?.thread.id;
    if (threadId == null) return;
    setTranslatedThreads((previous) => {
      const next = new Set(previous);
      if (next.has(threadId)) next.delete(threadId);
      else next.add(threadId);
      return next;
    });
  }, [detail]);

  const changeTranslateTarget = useCallback((target: TranslateTarget) => {
    setTranslateTarget(target);
    saveTranslateTarget(target);
  }, []);

  // AI settings changed: drop the in-memory translations and retranslate the
  // open thread with the new provider.
  const handleAiChanged = useCallback(() => {
    clearClientTranslationCache();
    setTranslationRevision((value) => value + 1);
    void refreshAiAvailability();
  }, [refreshAiAvailability]);

  useEffect(() => {
    try {
      localStorage.setItem(LIST_FILTER_KEY, listFilter);
    } catch {
      // localStorage can be unavailable; the filter still works this session
    }
  }, [listFilter]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  // The list/reader proportions follow the responsive breakpoints; re-clamp a
  // remembered width when the window crosses one.
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const refreshAccounts = useCallback(async (): Promise<boolean> => {
    try {
      const list = await api.accounts();
      setAccounts(list);
      setAccountsLoaded(true);
      setBackendError(null);
      return true;
    } catch (error) {
      setBackendError(describeError(error));
      return false;
    }
  }, []);

  const refreshMailboxes = useCallback(async (): Promise<Mailbox[]> => {
    try {
      const list = await api.mailboxes();
      setMailboxes(list);
      return list;
    } catch {
      // backend banner is handled by accounts
      return [];
    }
  }, []);

  const buildParams = useCallback((append: boolean) => {
    const current = selectionRef.current;
    const params = new URLSearchParams();
    params.set("limit", String(PAGE_SIZE));
    params.set("offset", String(append ? threadsRef.current.length : 0));

    if (listFilterRef.current === "unread") params.set("unread", "1");

    const q = queryRef.current.trim();
    if (q) {
      params.set("q", q);
    } else if (current.kind === "account") {
      params.set("account", current.accountId);
    } else if (current.kind === "mailbox") {
      params.set("account", current.accountId);
      params.set("mailbox", current.path);
    } else if (current.kind === "flagged") {
      params.set("view", "flagged");
      params.set("account", current.accountId);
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

        // Fetch the body text of the page the user is looking at, so opening
        // one of these threads does not wait for the server.
        const uncached = result.threads
          .filter(
            (thread) =>
              thread.latestMessageId && !prefetchRequested.current.has(thread.latestMessageId),
          )
          .slice(0, PREFETCH_PAGE_SIZE);
        if (uncached.length) {
          for (const thread of uncached) prefetchRequested.current.add(thread.latestMessageId!);
          void api.prefetch(uncached.map((thread) => thread.id)).catch(() => {
            for (const thread of uncached) prefetchRequested.current.delete(thread.latestMessageId!);
          });
        }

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
          showToast(describeError(error));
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
    async (threadId: number, options?: { silent?: boolean; markRead?: boolean }) => {
      const requestId = ++detailReq.current;
      setDetailLoading(true);
      try {
        const result = await api.thread(threadId);
        if (requestId !== detailReq.current) return;
        setDetail(result);
        setBodies({});
        setBodyLoading({});
        // A reload caused by a flag change must keep the requested unread
        // state instead of immediately marking the thread read again.
        if (options?.markRead !== false) markThreadRead(result);
      } catch (error) {
        if (requestId === detailReq.current && !options?.silent) {
          showToast(describeError(error));
        }
      } finally {
        if (requestId === detailReq.current) setDetailLoading(false);
      }
    },
    [markThreadRead, showToast],
  );

  const loadBody = useCallback(
    async (messageId: number, force = false) => {
      if (bodiesRef.current[messageId] || bodyLoadingRef.current[messageId]) return;
      // A failed fetch must not be retried by the MessageCard effect forever.
      // The reader shows an inline error with an explicit retry action.
      if (!force && bodyErrorsRef.current[messageId]) return;
      setBodyLoading((previous) => ({ ...previous, [messageId]: true }));
      try {
        const body = await api.body(messageId);
        setBodies((previous) => ({ ...previous, [messageId]: body }));
        setBodyErrors((previous) => {
          if (!previous[messageId]) return previous;
          const next = { ...previous };
          delete next[messageId];
          return next;
        });
      } catch (error) {
        const message = describeError(error);
        setBodyErrors((previous) => ({ ...previous, [messageId]: message }));
      } finally {
        setBodyLoading((previous) => {
          const next = { ...previous };
          delete next[messageId];
          return next;
        });
      }
    },
    [],
  );

  const retryBody = useCallback(
    (messageId: number) => {
      setBodyErrors((previous) => {
        if (!previous[messageId]) return previous;
        const next = { ...previous };
        delete next[messageId];
        return next;
      });
      void loadBody(messageId, true);
    },
    [loadBody],
  );

  // The reader's message cards run an effect on this callback. A new
  // function on every render would restart that effect for every card each
  // time a body arrives.
  const onLoadBody = useCallback(
    (messageId: number) => {
      void loadBody(messageId);
    },
    [loadBody],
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
        showToast(describeError(error));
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
        showToast(describeError(error));
      }
    },
    [scheduleRefresh, showToast, updateMessage],
  );

  // Right-click actions on a list row operate on the whole conversation:
  // marking one row unread has to reach every message in its thread.
  const setThreadUnread = useCallback(
    async (thread: ThreadSummary, unread: boolean) => {
      const previousDetail = detail?.thread.id === thread.id ? detail : null;
      setThreads((previous) =>
        previous.map((item) =>
          item.id === thread.id ? { ...item, hasUnread: unread } : item,
        ),
      );
      setDetail((previous) => {
        if (!previous || previous.thread.id !== thread.id) return previous;
        return {
          thread: { ...previous.thread, hasUnread: unread },
          messages: previous.messages.map((message) => ({
            ...message,
            isUnread: unread,
          })),
        };
      });
      try {
        await api.threadFlags(thread.id, { isUnread: unread });
        showToast(i18n.t(unread ? "app.toast.markedUnread" : "app.toast.markedRead"));
        scheduleRefresh();
      } catch (error) {
        setThreads((previous) =>
          previous.map((item) =>
            item.id === thread.id ? { ...item, hasUnread: thread.hasUnread } : item,
          ),
        );
        if (previousDetail) setDetail(previousDetail);
        showToast(describeError(error));
      }
    },
    [detail, scheduleRefresh, showToast],
  );

  // "Mark all read" belongs to the inbox (one account's or the unified one)
  // and to the spam folder, and only while that scope still has unread mail.
  // Drafts, Trash, Sent, flagged and search views never offer it. An empty
  // target is the unified inbox: every account's inbox and nothing else.
  const markAllReadTarget = useMemo(() => {
    if (query.trim()) return null;
    if (selection.kind === "unified") return {};
    if (selection.kind === "account") return { accountId: selection.accountId };
    if (
      selection.kind === "mailbox" &&
      (selection.role === "inbox" || selection.role === "spam")
    ) {
      return { accountId: selection.accountId, path: selection.path };
    }
    return null;
  }, [query, selection]);

  // The sidebar counts are per folder, so the icon follows the same numbers:
  // unread spam alone never brings it up while the inbox is read.
  const markAllReadUnread = useMemo(() => {
    if (!markAllReadTarget) return 0;
    if (markAllReadTarget.path) {
      const box = mailboxes.find(
        (item) =>
          item.accountId === markAllReadTarget.accountId &&
          item.path === markAllReadTarget.path,
      );
      return box?.unread ?? 0;
    }
    return mailboxes
      .filter(
        (box) =>
          box.role === "inbox" &&
          (!markAllReadTarget.accountId || box.accountId === markAllReadTarget.accountId),
      )
      .reduce((sum, box) => sum + (box.unread ?? 0), 0);
  }, [mailboxes, markAllReadTarget]);

  const markAllRead = useCallback(async () => {
    if (!markAllReadTarget || markingAllRead) return;
    setMarkingAllRead(true);
    try {
      const result = await api.markAllRead(markAllReadTarget);
      if (result.failures.length) {
        const failed = result.failures
          .map(
            (failure) =>
              accounts.find((account) => account.id === failure.accountId)?.email ??
              failure.path,
          )
          .join(i18n.t("common.listSeparator"));
        showToast(
          i18n.t("app.toast.markAllPartial", {
            count: result.failures.length,
            failed,
            error: noticeText(result.failures[0].error) ?? "",
          }),
        );
      } else {
        showToast(
          result.updated > 0
            ? i18n.t("app.toast.markedAllRead", { count: result.updated })
            : i18n.t("app.toast.noUnread"),
        );
      }
    } catch (error) {
      showToast(describeError(error));
    } finally {
      setMarkingAllRead(false);
      // The server already holds the new state; reload the list, the sidebar
      // counts and the open conversation from it instead of guessing locally.
      void refreshThreads(false);
      void refreshMailboxes();
      const threadId = selectedRef.current;
      if (threadId != null) void loadThread(threadId, { silent: true, markRead: false });
    }
  }, [
    accounts,
    loadThread,
    markAllReadTarget,
    markingAllRead,
    refreshMailboxes,
    refreshThreads,
    showToast,
  ]);

  const confirmAction = useCallback(
    (
      title: string,
      message: string,
      confirmLabel = i18n.t("app.confirm.delete"),
    ): Promise<boolean> => {
      confirmRef.current?.resolve(false);
      return new Promise((resolve) => {
        const request: ConfirmRequest = { title, message, confirmLabel, resolve };
        confirmRef.current = request;
        setConfirmRequest(request);
      });
    },
    [],
  );

  const answerConfirm = useCallback((confirmed: boolean) => {
    const request = confirmRef.current;
    confirmRef.current = null;
    setConfirmRequest(null);
    request?.resolve(confirmed);
  }, []);

  useEffect(() => {
    if (!confirmRequest) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") answerConfirm(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmRequest, answerConfirm]);

  /**
   * A moved message gets a new UID in Trash. Re-index that folder in the
   * background so opening it right after the move shows the mail.
   */
  const resyncTrash = useCallback(
    (accountIds: string[]) => {
      for (const accountId of new Set(accountIds)) {
        const trash = mailboxes.find(
          (box) => box.accountId === accountId && box.role === "trash",
        );
        if (!trash) continue;
        syncedMailboxes.current.delete(`${accountId}:${trash.path}`);
        void api
          .sync(accountId, trash.path)
          .then(() => {
            void refreshMailboxes();
            const current = selectionRef.current;
            if (
              current.kind === "mailbox" &&
              current.accountId === accountId &&
              current.path === trash.path
            ) {
              void refreshThreads(false);
            }
          })
          .catch(() => {
            // Let the next visit to Trash retry the folder sync.
            syncedMailboxes.current.delete(`${accountId}:${trash.path}`);
          });
      }
    },
    [mailboxes, refreshMailboxes, refreshThreads],
  );

  const removeThread = useCallback(
    async (thread: ThreadSummary) => {
      const permanent = trashMode;
      if (
        permanent &&
        !(await confirmAction(
          i18n.t("app.confirm.permanentDeleteTitle"),
          i18n.t("app.confirm.permanentDeleteMessage"),
          i18n.t("app.confirm.permanentDeleteConfirm"),
        ))
      ) {
        return;
      }

      // Remove the row immediately; the API call can take a moment while the
      // messages are moved to the server's Trash folder.
      setThreads((previous) => previous.filter((item) => item.id !== thread.id));
      setTotal((previous) => Math.max(0, previous - 1));
      previewRequested.current.delete(thread.id);
      if (selectedRef.current === thread.id) {
        setSelectedThreadId(null);
        setDetail(null);
      }
      try {
        const result = await api.deleteThread(thread.id, { permanent });
        showToast(
          permanent
            ? i18n.t("app.toast.permanentlyDeleted")
            : result.trashed
              ? i18n.t("app.toast.movedToTrash", {
                  folder: i18n.t("common.mailbox.role.trash"),
                })
              : i18n.t("app.toast.deleted"),
        );
        if (!permanent && result.trashed) resyncTrash([thread.accountId]);
        scheduleRefresh();
      } catch (error) {
        showToast(describeError(error));
        void refreshThreads(false);
        void refreshMailboxes();
      }
    },
    [
      confirmAction,
      refreshMailboxes,
      refreshThreads,
      resyncTrash,
      scheduleRefresh,
      showToast,
      trashMode,
    ],
  );

  const deleteMessage = useCallback(
    async (message: MessageDetail) => {
      if (message.isDraft) {
        if (
          !(await confirmAction(
            i18n.t("app.confirm.deleteDraftTitle"),
            i18n.t("app.confirm.deleteDraftMessage"),
            i18n.t("app.confirm.deleteDraftConfirm"),
          ))
        )
          return;
        try {
          await api.discardDraft(message.id);
          showToast(i18n.t("app.toast.draftDeleted"));
          setSelectedThreadId(null);
          setDetail(null);
          scheduleRefresh();
        } catch (error) {
          showToast(describeError(error));
        }
        return;
      }
      if (
        !(await confirmAction(
          i18n.t("app.confirm.deleteMessageTitle"),
          i18n.t("app.confirm.deleteMessageMessage"),
        ))
      )
        return;
      try {
        await api.deleteMessage(message.id);
        showToast(i18n.t("app.toast.deleted"));
        setSelectedThreadId(null);
        setDetail(null);
        scheduleRefresh();
      } catch (error) {
        showToast(describeError(error));
      }
    },
    [confirmAction, scheduleRefresh, showToast],
  );

  const enableImages = useCallback(
    (message: MessageDetail) => {
      updateMessage(message.id, { showImages: true });
      void api.setShowImages(message.id, true).catch((error) => {
        showToast(describeError(error));
      });
    },
    [showToast, updateMessage],
  );

  /**
   * Opens the composer for one message: reply, reply all or forward.
   *
   * A reply asks the server for a Reply-To header the stored copy does not
   * have yet. A forward quotes the whole message and carries its attachments,
   * so it loads the body when the card was never expanded and downloads the
   * files that fit the composer's limits before the sheet opens.
   */
  const openComposerFor = useCallback(
    async (message: MessageDetail, mode: ComposeMode) => {
      if (openingComposeRef.current) return;
      openingComposeRef.current = true;
      try {
        let body = bodies[message.id];
        if (mode === "forward" && !body) {
          try {
            body = await api.body(message.id);
          } catch (error) {
            // The composer still opens; the quote says the body is missing.
            showToast(describeError(error));
          }
        }
        const quoted = quotedText(body);
        // Mail stored before Reply-To was kept has none in the detail; the
        // server reads the header for it. A failure just falls back to From.
        let replyTo = message.replyTo ?? [];
        if (mode !== "forward" && replyTo.length === 0) {
          try {
            replyTo = (await api.replyTo(message.id)).replyTo ?? [];
          } catch {
            replyTo = [];
          }
        }
        const { to, cc } = replyRecipients(
          {
            from: message.from,
            to: message.to,
            cc: message.cc,
            replyTo,
          },
          accounts.map((account) => account.email),
          mode,
        );
        const subject = replySubject(message.subject, mode);
        const quoteStyle =
          "margin:10px 0;padding-left:12px;border-left:3px solid #d8d8d2;color:#6f6f68";
        let quoteHeaderHtml: string;
        let quoteHeaderText: string;
        let quotedHtml: string;
        if (mode === "forward") {
          const lines = forwardQuoteLines(message, currentLocale());
          quoteHeaderHtml = lines.map(escapeHtml).join("<br>");
          quoteHeaderText = lines.join("\n");
          // A forward that could not load the original says so; one whose
          // original really is empty quotes nothing.
          quotedHtml = quoted
            ? escapeHtml(quoted).replace(/\n/g, "<br>")
            : body
              ? ""
              : i18n.t("mail.bodyNotLoaded");
        } else {
          const quoteHeader = i18n.t("mail.reply.attribution", {
            date: fullDate(message.dateSent || message.dateReceived, currentLocale()),
            name: personLabel(message.from),
          });
          quoteHeaderHtml = escapeHtml(quoteHeader);
          quoteHeaderText = quoteHeader;
          quotedHtml = quoted
            ? escapeHtml(quoted).replace(/\n/g, "<br>")
            : i18n.t("mail.bodyNotLoaded");
        }

        let attachments: OutgoingAttachment[] | undefined;
        if (mode === "forward") {
          const plan = planForwardAttachments(message.attachments);
          const loaded: OutgoingAttachment[] = [];
          let skipped = plan.skipped.length;
          let failed = 0;
          let total = 0;
          for (const attachment of plan.keep) {
            try {
              const response = await fetch(api.attachmentUrl(attachment.id));
              if (!response.ok) throw new Error(`HTTP ${response.status}`);
              const bytes = new Uint8Array(await response.arrayBuffer());
              // The declared size can be off; the bytes decide what fits.
              if (!fitsAttachment(total, bytes.byteLength)) {
                skipped += 1;
                continue;
              }
              total += bytes.byteLength;
              loaded.push({
                filename: attachment.filename || "attachment",
                mimeType: attachment.mimeType || "application/octet-stream",
                size: bytes.byteLength,
                dataBase64: bytesToBase64(bytes),
              });
            } catch {
              failed += 1;
            }
          }
          attachments = loaded;
          if (skipped > 0) {
            showToast(i18n.t("app.toast.attachmentsSkipped", { count: skipped }));
          }
          if (failed > 0) showToast(i18n.t("app.toast.attachmentsFailed"));
        }

        setComposer({
          accountId: message.accountId,
          to,
          cc,
          subject,
          bodyHtml: `<p><br></p><p class="bunmail-quote-header" style="color:#6f6f68;font-size:13px">${quoteHeaderHtml}</p><blockquote style="${quoteStyle}">${quotedHtml}</blockquote>`,
          bodyText: `\n\n${quoteHeaderText}\n> ${quoted.replace(/\n/g, "\n> ")}`,
          ...(attachments ? { attachments } : {}),
          // A forward is a new message: it only carries the original's text.
          inReplyTo: mode === "forward" ? null : message.messageId,
          references:
            mode === "forward"
              ? []
              : [
                  ...new Set([
                    ...(message.references ?? []),
                    ...(message.messageId ? [message.messageId] : []),
                  ]),
                ],
          signatureKind: "reply",
        });
      } finally {
        openingComposeRef.current = false;
      }
    },
    [accounts, bodies, showToast],
  );

  // ---------------------------------------------------------- thread moves
  /**
   * One move from the reader toolbar. With `sources` the conversation leaves
   * the open view, so the reader closes; without it the thread is reloaded.
   */
  const moveOpenThread = useCallback(
    async (target: string, toast: string) => {
      const threadId = detail?.thread.id;
      if (threadId == null) return;
      const sources = moveSources(selectionRef.current, queryRef.current);
      try {
        await api.moveThread(threadId, sources ? { target, sources } : { target });
        showToast(toast);
        scheduleRefresh();
        if (sources) {
          setSelectedThreadId(null);
          setDetail(null);
        } else {
          void loadThread(threadId, { silent: true, markRead: false });
        }
      } catch (error) {
        // Nothing changed on screen: the conversation stays where it was.
        showToast(describeError(error));
      }
    },
    [detail, loadThread, scheduleRefresh, showToast],
  );

  const moveOpenThreadToFolder = useCallback(
    (path: string) => {
      const folder = mailboxes.find(
        (box) => box.accountId === detail?.thread.accountId && box.path === path,
      );
      void moveOpenThread(
        path,
        i18n.t("app.toast.movedTo", {
          folder: folder ? mailboxDisplayName(folder, currentLocale()) : path,
        }),
      );
    },
    [detail, mailboxes, moveOpenThread],
  );

  // ---------------------------------------------------------- batch actions
  /**
   * One batch request for the list bar and the row context menu. A permanent
   * delete asks once for the whole selection; everything else runs at once.
   */
  const runListAction = useCallback(
    async (action: ListAction, threadIds: number[], target?: string) => {
      const ids = [...new Set(threadIds)];
      const request = listActionRequest(action, { trashMode, target });
      if (!ids.length || !request) return;
      if (
        request.action === "delete" &&
        !(await confirmAction(
          i18n.t("app.confirm.permanentDeleteTitle"),
          i18n.t("app.confirm.permanentDeleteThreads", { count: ids.length }),
          i18n.t("app.confirm.permanentDeleteConfirm"),
        ))
      ) {
        return;
      }
      const sources = moveSources(selectionRef.current, queryRef.current);
      try {
        const { results } = await api.batchThreads({
          threadIds: ids,
          action: request.action,
          ...(request.target ? { target: request.target } : {}),
          ...(sources ? { sources } : {}),
        });
        showToast(batchToast(batchSummary(results)));
        scheduleRefresh();
        if (request.action === "trash") {
          const accountIds = threadsRef.current
            .filter((thread) => ids.includes(thread.id))
            .map((thread) => thread.accountId);
          resyncTrash(accountIds);
        }
        // The open conversation follows the same rule as a single move.
        const openId = selectedRef.current;
        const relocating =
          request.action !== "read" &&
          request.action !== "unread" &&
          request.action !== "star";
        if (openId != null && ids.includes(openId) && relocating) {
          if (sources) {
            setSelectedThreadId(null);
            setDetail(null);
          } else {
            void loadThread(openId, { silent: true, markRead: false });
          }
        }
      } catch (error) {
        showToast(describeError(error));
      }
    },
    [confirmAction, loadThread, resyncTrash, scheduleRefresh, showToast, trashMode],
  );

  const openMoveMenu = useCallback((threadIds: number[], x: number, y: number) => {
    setMoveMenu({ threadIds, x, y });
  }, []);

  // Folders "Move to…" offers for the rows it was opened for, grouped by
  // account: a folder path only means something inside its own account.
  const moveMenuGroups = useMemo<MoveFolderGroup[]>(() => {
    if (!moveMenu) return [];
    const rows = moveMenu.threadIds
      .map((id) => threads.find((thread) => thread.id === id))
      .filter((thread): thread is ThreadSummary => Boolean(thread));
    const accountIds = [...new Set(rows.map((thread) => thread.accountId))];
    return accountIds.map((accountId) => {
      const account = accounts.find((item) => item.id === accountId);
      const options = moveFolderOptions(
        mailboxes,
        accountId,
        viewFolderPaths(mailboxes, accountId, selection, query),
      );
      // The folders that sit below another one are listed under it.
      const sections = moveFolderSections(options);
      return {
        accountId,
        label:
          accountIds.length > 1
            ? account?.displayName || account?.email || accountId
            : "",
        folders: sections.folders,
        nested: sections.nested,
      };
    });
  }, [accounts, mailboxes, moveMenu, query, selection, threads]);

  const pickMoveFolder = useCallback(
    (accountId: string, path: string) => {
      const ids = (moveMenu?.threadIds ?? []).filter(
        (id) => threadsRef.current.find((thread) => thread.id === id)?.accountId === accountId,
      );
      setMoveMenu(null);
      void runListAction("move", ids, path);
    },
    [moveMenu, runListAction],
  );

  // --------------------------------------------------------------- eml export
  /**
   * "Save as eml" for the rows the menu stands for. The sidecar names the
   * files and applies the fifty-message ceiling; the shell writes them.
   */
  const exportEml = useCallback(
    async (threadIds: number[]) => {
      if (!threadIds.length) return;
      try {
        const list = await api.emlList(threadIds);
        if (!list.files.length) {
          showToast(i18n.t("app.toast.emlEmpty"));
          return;
        }
        if (list.files.length > 1) {
          showToast(i18n.t("app.toast.emlExporting", { n: list.files.length }));
        }
        const result = await runEmlExport(list.files, (messageId) =>
          api.messageEml(messageId),
        );
        if (result.cancelled) return;
        if (!result.saved && result.failed) {
          showToast(i18n.t("app.toast.emlFailed", { n: result.failed }));
          return;
        }
        showToast(
          i18n.t(
            result.failed > 0 ? "app.toast.emlExportedFailed" : "app.toast.emlExported",
            { n: result.saved, failed: result.failed },
          ),
        );
      } catch (error) {
        showToast(describeError(error));
      }
    },
    [showToast],
  );

  // ------------------------------------------------------------- empty trash
  const emptyTrash = useCallback(async () => {
    if (selection.kind !== "mailbox" || selection.role !== "trash" || emptyingTrash) return;
    const { accountId, path } = selection;
    const confirmed = await confirmAction(
      i18n.t("app.confirm.emptyTrashTitle"),
      i18n.t("app.confirm.emptyTrashMessage"),
      i18n.t("app.confirm.emptyTrashConfirm"),
    );
    if (!confirmed) return;
    setEmptyingTrash(true);
    try {
      const result = await api.emptyMailbox({ accountId, path });
      showToast(i18n.t("app.toast.emptied", { count: result.deleted }));
      clearSelection();
      // Everything the reader showed came from this folder.
      setSelectedThreadId(null);
      setDetail(null);
      scheduleRefresh();
    } catch (error) {
      showToast(describeError(error));
    } finally {
      setEmptyingTrash(false);
    }
  }, [clearSelection, confirmAction, emptyingTrash, scheduleRefresh, selection, showToast]);

  const writeDraft = useCallback(
    async (message: MessageDetail) => {
      if (openingDraft) return;
      setOpeningDraft(true);
      try {
        const draft = await api.draftMessage(message.id);
        setComposer({
          accountId: draft.accountId,
          draftId: draft.draftId ?? undefined,
          to: draft.to,
          cc: draft.cc,
          bcc: draft.bcc,
          subject: draft.subject,
          bodyHtml: draft.html || undefined,
          bodyText: draft.html ? undefined : draft.text,
          attachments: draft.attachments,
          inReplyTo: draft.inReplyTo,
          references: draft.references,
          draftMessageId: message.id,
        });
      } catch (error) {
        showToast(describeError(error));
      } finally {
        setOpeningDraft(false);
      }
    },
    [openingDraft, showToast],
  );

  // The list's "Compose" action must open the draft exactly like the reader
  // header: load the conversation, pick the same draft message, then reuse
  // writeDraft so the composer seed stays identical.
  const writeDraftFromList = useCallback(
    async (thread: ThreadSummary) => {
      if (openingDraft) return;
      try {
        const detail = await api.thread(thread.id);
        const draftMessage =
          [...detail.messages].reverse().find((message) => message.isDraft) ??
          detail.messages[detail.messages.length - 1];
        if (!draftMessage) {
          showToast(i18n.t("app.toast.draftNotFound"));
          return;
        }
        await writeDraft(draftMessage);
      } catch (error) {
        showToast(describeError(error));
      }
    },
    [openingDraft, showToast, writeDraft],
  );

  const addAccount = useCallback(() => setAddOpen(true), []);

  const openExportAccounts = useCallback(() => {
    if (!accounts.length) {
      showToast(i18n.t("app.toast.nothingToExport"));
      return;
    }
    setExportOpen(true);
  }, [accounts.length, showToast]);

  const beginImportAccounts = useCallback(async () => {
    try {
      const file = await pickAccountsFile();
      if (file) setImportFile(file);
    } catch (error) {
      showToast(describeError(error));
    }
  }, [showToast]);

  const handleAccountsImported = useCallback(
    (result: AccountImportResult) => {
      if (result.added > 0) {
        showToast(i18n.t("app.toast.imported", { count: result.added }));
      }
      void refreshAccounts();
      void refreshMailboxes();
      void refreshThreads(false);
    },
    [refreshAccounts, refreshMailboxes, refreshThreads, showToast],
  );

  // The native Bun Mail menu dispatches CustomEvents; the menu itself has no
  // account data, so the web layer decides whether an export is possible.
  useEffect(() => {
    const onExport = () => openExportAccounts();
    const onImport = () => void beginImportAccounts();
    window.addEventListener("bunmail:export-accounts", onExport);
    window.addEventListener("bunmail:import-accounts", onImport);
    return () => {
      window.removeEventListener("bunmail:export-accounts", onExport);
      window.removeEventListener("bunmail:import-accounts", onImport);
    };
  }, [openExportAccounts, beginImportAccounts]);

  const compose = useCallback(() => {
    setComposer({
      accountId: selectionAccountId(selectionRef.current) ?? accounts[0]?.id ?? null,
      signatureKind: "new",
    });
  }, [accounts]);

  const handleAccountAdded = useCallback(
    async (account: Account) => {
      await refreshAccounts();
      const list = await refreshMailboxes();
      const inbox = list.find(
        (box) => box.accountId === account.id && box.role === "inbox",
      );
      setSelection(
        inbox
          ? { kind: "mailbox", accountId: account.id, path: inbox.path, role: "inbox" }
          : { kind: "account", accountId: account.id },
      );
      showToast(i18n.t("app.toast.accountAdded", { email: account.email }));
    },
    [refreshAccounts, refreshMailboxes, showToast],
  );

  const reconnect = useCallback(
    async (account: Account) => {
      try {
        await api.reconnect(account.id);
        showToast(i18n.t("app.toast.reconnecting", { email: account.email }));
        setTimeout(() => void refreshAccounts(), 800);
      } catch (error) {
        showToast(describeError(error));
      }
    },
    [refreshAccounts, showToast],
  );

  const copyAccountAddress = useCallback(
    async (account: Account) => {
      const copied = await copyText(account.email);
      showToast(
        copied
          ? i18n.t("app.toast.copied", { email: account.email })
          : i18n.t("app.toast.copyFailed"),
      );
    },
    [showToast],
  );

  // The shell reloads a background webview after a long absence to release
  // the WebKit process's memory. A page that boots while the app is not in use
  // must not fetch, poll or render the mailbox: it waits (polling the native
  // window state, which resumes even when WebKit suspends the page) until the
  // user can actually see it.
  useEffect(() => {
    let cancelled = false;
    let resolved = false;
    let lastReported: boolean | null = null;
    let latest = 0;
    let timer: ReturnType<typeof setInterval> | null = null;

    const report = (inUse: boolean) => {
      if (lastReported === inUse) return;
      lastReported = inUse;
      reportAppVisibility(inUse);
    };

    const check = async () => {
      const ticket = ++latest;
      const shell = await shellVisibility();
      const inUse = shell ? shell.inUse : !document.hidden;
      if (cancelled || ticket !== latest) return;
      windowInUseRef.current = inUse;
      report(inUse);
      if (!inUse || resolved) return;
      resolved = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      readyRef.current = true;
      setReady(true);
    };

    timer = setInterval(() => {
      if (!resolved) void check();
    }, 4_000);
    // Once the page is ready, the effect below owns activity changes.
    const onActivity = () => {
      if (!resolved) void check();
    };
    document.addEventListener("visibilitychange", onActivity);
    window.addEventListener("focus", onActivity);
    window.addEventListener("pageshow", onActivity);
    void check();

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", onActivity);
      window.removeEventListener("focus", onActivity);
      window.removeEventListener("pageshow", onActivity);
    };
  }, []);

  // Message notifications are on by default, so ask macOS for permission once
  // the app is up. After the first answer the system remembers the choice and
  // shows no prompt again.
  useEffect(() => {
    if (!ready) return;
    void api
      .notificationSettings()
      .then((settings) => {
        if (settings.notify || settings.dockBadge) requestNotificationPermission();
      })
      .catch(() => {
        // The settings page can still turn notifications on later.
      });
  }, [ready]);

  // Window usage after boot: tell the sidecar so it can reclaim caches while
  // the app is hidden, minimized, occluded or simply behind another app, and
  // refresh stale data when it comes back. DOM focus/blur usually arrive
  // immediately; the interval is the fallback for occlusion changes that do
  // not move keyboard focus.
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    // Boot already reported the in-use window, so start from that state and
    // only report actual transitions.
    let lastInUse: boolean | null = true;
    let latest = 0;
    let timer: ReturnType<typeof setInterval> | null = null;
    windowInUseRef.current = true;

    const check = async () => {
      const ticket = ++latest;
      const shell = await shellVisibility();
      const inUse = shell ? shell.inUse : !document.hidden;
      if (cancelled || ticket !== latest || inUse === lastInUse) return;
      lastInUse = inUse;
      windowInUseRef.current = inUse;
      reportAppVisibility(inUse);
      if (!inUse) return;
      void refreshAccounts();
      void refreshMailboxes();
      void refreshThreads(false);
      void refreshAiAvailability();
      const threadId = selectedRef.current;
      if (threadId != null) {
        void loadThread(threadId, { silent: true, markRead: false });
      }
    };

    const onActivity = () => void check();
    document.addEventListener("visibilitychange", onActivity);
    window.addEventListener("focus", onActivity);
    window.addEventListener("blur", onActivity);
    window.addEventListener("pageshow", onActivity);
    timer = setInterval(() => void check(), 5_000);
    void check();

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onActivity);
      window.removeEventListener("focus", onActivity);
      window.removeEventListener("blur", onActivity);
      window.removeEventListener("pageshow", onActivity);
      if (timer) clearInterval(timer);
    };
  }, [
    ready,
    refreshAccounts,
    refreshMailboxes,
    refreshThreads,
    loadThread,
    refreshAiAvailability,
  ]);

  // initial load
  // The debug shell starts the Bun sidecar next to the webview, so the first
  // API calls can race the backend. Retry until it is reachable instead of
  // leaving the empty "Cannot reach the local service" state on screen.
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const boot = async () => {
      const reachable = await refreshAccounts();
      if (cancelled) return;
      if (!reachable) {
        if (attempt < 60) {
          attempt += 1;
          timer = setTimeout(() => void boot(), 500);
        }
        return;
      }
      void refreshMailboxes();
      void refreshThreads(false);
      void refreshAiAvailability();
    };

    void boot();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [ready, refreshAccounts, refreshMailboxes, refreshThreads, refreshAiAvailability]);

  // lazily sync non-INBOX folders the first time they are opened
  useEffect(() => {
    if (!ready) return;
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
        showToast(describeError(error));
      });
  }, [ready, selection, refreshMailboxes, refreshThreads, showToast]);

  // poll account statuses as a fallback for missed SSE events
  useEffect(() => {
    if (!ready) return;
    const timer = setInterval(() => {
      // A background page has no reason to poll; the usage effect refreshes
      // everything when the app comes back to the foreground.
      if (!windowInUseRef.current || document.hidden) return;
      void refreshAccounts();
    }, 15_000);
    return () => clearInterval(timer);
  }, [ready, refreshAccounts]);

  // selection / query changes reload the list
  useEffect(() => {
    if (!ready) return;
    if (!listInitializedRef.current) {
      // First run after boot: the selection and open thread were restored from
      // the session snapshot, so only the list for it has to load.
      listInitializedRef.current = true;
    } else {
      setSelectedThreadId(null);
      setDetail(null);
      previewRequested.current.clear();
    }
    const timer = setTimeout(() => void refreshThreads(false), query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [ready, selection, query, listFilter, refreshThreads]);

  // load the selected thread
  useEffect(() => {
    if (!ready) return;
    if (selectedThreadId == null) {
      setDetail(null);
      return;
    }
    void loadThread(selectedThreadId);
  }, [ready, selectedThreadId, loadThread]);

  // live events
  useEffect(() => {
    if (!ready) return;
    const unsubscribe = subscribeEvents((event) => {
      if (event.type === "status" && event.accountId && event.status) {
        setAccounts((previous) =>
          previous.map((account) =>
            account.id === event.accountId ? { ...account, status: event.status! } : account,
          ),
        );
      } else if (event.type === "mail" || event.type === "thread") {
        scheduleRefresh();
        // A draft save/delete updates the message we are currently reading;
        // reload it instead of leaving the old body on screen behind the
        // composer or after a deletion.
        if (event.type === "thread" && event.threadId === selectedRef.current) {
          // The thread may have just been deleted or moved; a background
          // reload should not surface "conversation not found" over the action's toast.
          // Flag changes keep their new unread state while reloading.
          void loadThread(event.threadId, {
            silent: true,
            markRead: event.origin !== "flags",
          });
        }
      } else if (event.type === "update" && event.update) {
        // The title-bar update pill listens for this instead of polling often.
        window.dispatchEvent(new CustomEvent("bunmail:update-state", { detail: event.update }));
      }
    });
    return unsubscribe;
  }, [ready, loadThread, scheduleRefresh]);

  // ------------------------------------------------------- session snapshot
  // The idle reload rebuilds the page from scratch; mirror the identifiable UI
  // state into sessionStorage so the same mailbox, conversation and reading
  // position come back. Only ids/offsets are stored, never mail content.
  const persistSession = useCallback(() => {
    const snapshot: UiSnapshot = {
      selection: selectionRef.current,
      threadId: selectedRef.current,
      scroll: { ...scrollRef.current },
      savedAt: Date.now(),
    };
    saveSnapshot(snapshot);
  }, []);

  useEffect(() => {
    persistSession();
  }, [selection, selectedThreadId, persistSession]);

  useEffect(() => {
    const onScroll = (event: Event) => {
      const element = event.target;
      if (!(element instanceof HTMLElement)) return;
      const slot = scrollSlotFor(element.className);
      if (!slot) return;
      scrollRef.current[slot] = element.scrollTop;
      if (sessionTimer.current) return;
      sessionTimer.current = setTimeout(() => {
        sessionTimer.current = null;
        persistSession();
      }, 600);
    };
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      if (sessionTimer.current) {
        clearTimeout(sessionTimer.current);
        sessionTimer.current = null;
      }
    };
  }, [persistSession]);

  // Restore each pane's reading position once its content is rendered. The
  // list effect reruns as further pages load, so a saved offset beyond the
  // first page is reached instead of being clamped to the initial height.
  useEffect(() => {
    if (!ready || !bootSession || restoredScrollRef.current.sidebar) return;
    if (!accounts.length && !mailboxes.length) return;
    requestAnimationFrame(() => {
      const element = document.querySelector<HTMLElement>(".sidebar-scroll");
      if (!element) return;
      element.scrollTop = bootSession.scroll.sidebar;
      restoredScrollRef.current.sidebar = true;
    });
  }, [ready, accounts, mailboxes]);

  useEffect(() => {
    if (!ready || !bootSession || restoredScrollRef.current.list) return;
    if (!threads.length) return;
    const element = document.querySelector<HTMLElement>(".thread-list");
    if (!element) return;
    element.scrollTop = bootSession.scroll.list;
    if (Math.abs(element.scrollTop - bootSession.scroll.list) <= 2) {
      restoredScrollRef.current.list = true;
    }
  }, [ready, threads]);

  useEffect(() => {
    if (!ready || !bootSession || restoredScrollRef.current.reader) return;
    if (!detail) return;
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const apply = () => {
      if (cancelled || restoredScrollRef.current.reader) return;
      const element = document.querySelector<HTMLElement>(".reader-scroll");
      if (element) {
        element.scrollTop = bootSession.scroll.reader;
        if (Math.abs(element.scrollTop - bootSession.scroll.reader) <= 2 || attempts >= 8) {
          restoredScrollRef.current.reader = true;
          return;
        }
      }
      attempts += 1;
      timer = setTimeout(apply, 250);
    };
    timer = setTimeout(apply, 80);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [ready, detail, bodies]);

  // A reload must never discard a draft or typed modal input: the shell skips
  // its idle webview reload while this guard is set.
  const reloadGuarded =
    composer !== null ||
    addOpen ||
    settingsOpen ||
    exportOpen ||
    importFile !== null ||
    reauthAccount !== null ||
    renameAccount !== null ||
    confirmRequest !== null ||
    openingDraft;

  useEffect(() => {
    setReloadGuard(reloadGuarded);
  }, [reloadGuarded]);

  // WKWebView's native context menu includes "Reload" on empty
  // areas, panels and modals. The app draws its own menus for mail, threads
  // and accounts, so suppress the native one everywhere except real text
  // controls where cut/copy/paste is expected.
  useEffect(() => {
    const suppressNativeMenu = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.("input, textarea, select, [contenteditable]")) return;
      event.preventDefault();
    };
    window.addEventListener("contextmenu", suppressNativeMenu, true);
    return () =>
      window.removeEventListener("contextmenu", suppressNativeMenu, true);
  }, []);

  // keyboard shortcuts
  useEffect(() => {
    const overlayOpen =
      addOpen ||
      Boolean(reauthAccount) ||
      Boolean(renameAccount) ||
      settingsOpen ||
      exportOpen ||
      Boolean(importFile) ||
      Boolean(confirmRequest);

    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (event.key === "Escape") {
        setAddOpen(false);
        setReauthAccount(null);
        setRenameAccount(null);
        setSettingsOpen(false);
        setExportOpen(false);
        setImportFile(null);
        // Escape closes whatever is on top first: a modal, the composer or an
        // open menu. With none of them open it clears the list selection.
        const menuOpen = Boolean(
          document.querySelector(".account-context-menu, .move-menu"),
        );
        if (!overlayOpen && !composer && !menuOpen) clearSelection();
        return;
      }
      // A modal owns the keyboard: shortcuts must not open the composer or
      // change the list behind it.
      if (overlayOpen) return;
      if (typing) return;

      if (event.key === "/") {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      // Compose answers a bare "w" only. Cmd+W must keep closing the window,
      // and any chord that merely contains w belongs to the system, not us.
      if (
        event.key === "w" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        if (composer) return;
        event.preventDefault();
        setComposer({
          accountId: selectionAccountId(selectionRef.current) ?? accounts[0]?.id ?? null,
          signatureKind: "new",
        });
        return;
      }
      if (event.key === "t" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (composer || settingsOpen || draftMode) return;
        if (!detail || (!translateOffered && !threadTranslated)) return;
        event.preventDefault();
        toggleTranslation();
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
  }, [
    accounts,
    composer,
    detail,
    translateOffered,
    threadTranslated,
    addOpen,
    reauthAccount,
    renameAccount,
    settingsOpen,
    exportOpen,
    importFile,
    confirmRequest,
    toggleTranslation,
    draftMode,
    clearSelection,
  ]);

  // The divider width: the CSS default until the user drags it, otherwise the
  // remembered value re-clamped to the range for the current window width.
  const listBounds = useMemo(() => listWidthBounds(viewportWidth), [viewportWidth]);
  const listWidth =
    storedListWidth == null
      ? defaultListWidth(viewportWidth)
      : clampListWidth(storedListWidth, viewportWidth);
  // The reader never gets narrower than the widest the list may become, so the
  // divider can never squeeze the mail out of sight.
  const readerMin = useMemo(() => readerMinWidth(viewportWidth), [viewportWidth]);
  const listWidthStyle = {
    ...(storedListWidth == null ? {} : { "--list-width": `${listWidth}px` }),
    "--reader-min-width": `${readerMin}px`,
  } as CSSProperties;

  const changeListWidth = useCallback((width: number, commit: boolean) => {
    setStoredListWidth(width);
    if (commit) saveListWidth(width);
  }, []);

  const resetListWidth = useCallback(() => {
    setStoredListWidth(null);
    clearListWidth();
  }, []);

  const title = useMemo(
    () => selectionTitle(selection, accounts, mailboxes, query, t, locale),
    [accounts, mailboxes, query, selection, t, locale],
  );

  const emptyTitle = query.trim()
    ? listFilter === "unread"
      ? t("app.empty.noMatchUnread")
      : t("app.empty.noMatch")
    : listFilter === "unread"
      ? t("app.empty.noUnread")
      : selection.kind === "unified"
        ? t("app.empty.inboxEmpty")
        : selection.kind === "flagged"
          ? t("app.empty.noFlagged")
          : t("app.empty.empty");
  const emptyHint = query.trim()
    ? t("app.empty.hintSearch")
    : listFilter === "unread"
      ? t("app.empty.hintUnread")
      : selection.kind === "flagged"
        ? t("app.empty.hintFlagged")
        : t("app.empty.hintDefault");

  const showAccount = selection.kind === "unified" || selection.kind === "sent";

  return (
    <div className="app" style={listWidthStyle}>
      <TooltipLayer />
      {/* A dialog's focus trap makes its siblings inert, which would swallow
          the mousedown Tauri needs to start a window drag. This strip carries
          data-modal-passthrough so it stays live. */}
      <div
        className="titlebar-drag"
        data-tauri-drag-region
        data-modal-passthrough=""
        aria-hidden="true"
      />
      <UpdateStatus />
      <Sidebar
        accounts={accounts}
        mailboxes={mailboxes}
        selection={selection}
        onSelect={setSelection}
        onAddAccount={addAccount}
        onCompose={compose}
        
        onReconnect={(account) => void reconnect(account)}
        onReauth={(account) => setReauthAccount(account)}
        onCopyAccount={(account) => void copyAccountAddress(account)}
        onChangeName={(account) => setRenameAccount(account)}
        onOpenSettings={() => openSettings()}
      />

      <main className="list-pane" ref={listPaneRef}>
        <header className="list-toolbar" data-tauri-drag-region="deep">
          <div className="list-title-row">
            <h2>{title}</h2>
            {markAllReadTarget && markAllReadUnread > 0 && (
              <div className="list-tools">
                <button
                  type="button"
                  className="icon-button"
                  title={t("app.list.markAllRead")}
                  aria-label={t("app.list.markAllRead")}
                  disabled={markingAllRead}
                  onClick={() => void markAllRead()}
                >
                  <MailCheckIcon size={16} />
                </button>
              </div>
            )}
            {trashMode && !searchActive && (
              <div className="list-tools">
                <button
                  type="button"
                  className="list-text-button"
                  title={t("app.list.emptyTrash")}
                  disabled={emptyingTrash}
                  onClick={() => void emptyTrash()}
                >
                  <TrashIcon size={14} />
                  {t("app.list.emptyTrash")}
                </button>
              </div>
            )}
          </div>

          <div className="search-row">
            <div className="search-box">
              <SearchIcon size={16} />
              <input
                ref={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("app.list.searchPlaceholder")}
                spellCheck={false}
              />
              {query && (
                <button className="icon-button small" onClick={() => setQuery("")} title={t("app.list.clear")}>
                  <CloseIcon size={14} />
                </button>
              )}
            </div>
            <button
              type="button"
              className={`filter-button ${listFilter === "all" ? "" : "active"}`}
              aria-label={t("app.list.filterAria", { label: t(LIST_FILTER_LABEL[listFilter]) })}
              title={t("app.list.filterTitle")}
              onClick={() => setListFilter((current) => NEXT_LIST_FILTER[current])}
            >
              {listFilter === "unread" ? <MailIcon size={14} /> : <InboxIcon size={14} />}
              <span>{t(LIST_FILTER_LABEL[listFilter])}</span>
            </button>
          </div>

          {selectedIds.size > 0 && (
            <div className="batch-bar" role="toolbar" aria-label={t("app.batch.toolbar")}>
              <div className="batch-info">
                <span className="batch-count">
                  {t("app.batch.selected", { count: selectedIds.size })}
                </span>
                <button type="button" className="link" onClick={selectAllVisible}>
                  {t("app.batch.selectAll")}
                </button>
                <button type="button" className="link" onClick={clearSelection}>
                  {t("app.batch.clear")}
                </button>
              </div>
              {!draftMode && (
                <div className="batch-actions">
                  <button
                    type="button"
                    className="icon-button small"
                    title={t("app.batch.archive")}
                    aria-label={t("app.batch.archive")}
                    onClick={() => void runListAction("archive", [...selectedIds])}
                  >
                    <ArchiveIcon size={15} />
                  </button>
                  <button
                    ref={batchMoveRef}
                    type="button"
                    className="icon-button small"
                    title={t("app.batch.moveTo")}
                    aria-label={t("app.batch.moveTo")}
                    aria-haspopup="menu"
                    onClick={() => {
                      const rect = batchMoveRef.current?.getBoundingClientRect();
                      openMoveMenu(
                        [...selectedIds],
                        rect ? rect.left : 8,
                        rect ? rect.bottom + 6 : 8,
                      );
                    }}
                  >
                    <FolderIcon size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button small"
                    title={t(spamMode ? "app.batch.notSpam" : "app.batch.spam")}
                    aria-label={t(spamMode ? "app.batch.notSpam" : "app.batch.spam")}
                    onClick={() =>
                      void runListAction(spamMode ? "notspam" : "spam", [...selectedIds])
                    }
                  >
                    {spamMode ? <InboxIcon size={15} /> : <SpamIcon size={15} />}
                  </button>
                  {showRestore && (
                    <button
                      type="button"
                      className="icon-button small"
                      title={t("app.batch.restore")}
                      aria-label={t("app.batch.restore")}
                      onClick={() => void runListAction("restore", [...selectedIds])}
                    >
                      <InboxIcon size={15} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-button small"
                    title={t("app.batch.markRead")}
                    aria-label={t("app.batch.markRead")}
                    onClick={() => void runListAction("read", [...selectedIds])}
                  >
                    <MailOpenIcon size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button small"
                    title={t("app.batch.markUnread")}
                    aria-label={t("app.batch.markUnread")}
                    onClick={() => void runListAction("unread", [...selectedIds])}
                  >
                    <MailIcon size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button small"
                    title={t("app.batch.star")}
                    aria-label={t("app.batch.star")}
                    onClick={() => void runListAction("star", [...selectedIds])}
                  >
                    <StarIcon size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button small danger"
                    title={t(trashMode ? "app.batch.deletePermanent" : "app.batch.delete")}
                    aria-label={t(trashMode ? "app.batch.deletePermanent" : "app.batch.delete")}
                    onClick={() => void runListAction("delete", [...selectedIds])}
                  >
                    <TrashIcon size={15} />
                  </button>
                </div>
              )}
            </div>
          )}

          {backendError && (
            <div className="backend-error">
              {t("app.backendError", { error: backendError })}
              <button className="link" onClick={() => void refreshAccounts()}>
                {t("app.retry")}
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
          onSelect={openThread}
          onLoadMore={() => void refreshThreads(true)}
          onSetUnread={(thread, unread) => void setThreadUnread(thread, unread)}
          onDelete={(thread) => void removeThread(thread)}
          draftMode={draftMode}
          trashMode={trashMode}
          writingDraft={openingDraft}
          onWriteDraft={(thread) => void writeDraftFromList(thread)}
          emptyTitle={emptyTitle}
          emptyHint={emptyHint}
          selectedIds={selectedIds}
          onToggleSelect={toggleRow}
          onRangeSelect={selectRange}
          spamMode={spamMode}
          showRestore={showRestore}
          onListAction={(action, ids) => void runListAction(action, ids)}
          onOpenMoveMenu={openMoveMenu}
          onSaveEml={(threadIds) => void exportEml(threadIds)}
        />
      </main>

      {moveMenu && (
        <MoveMenu
          groups={moveMenuGroups}
          x={moveMenu.x}
          y={moveMenu.y}
          onPick={pickMoveFolder}
          onClose={() => setMoveMenu(null)}
        />
      )}

      <ListResizer
        paneRef={listPaneRef}
        value={listWidth}
        minWidth={listBounds.min}
        maxWidth={listBounds.max}
        onResize={changeListWidth}
        onReset={resetListWidth}
      />

      {!ready || !accountsLoaded ? (
        // The renderer can be reloaded while the app is not in use (hidden,
        // minimized, behind another app). Do not show onboarding before the
        // first account list arrives; that would tell an existing user to add
        // their first account. Waiting for the list also avoids the same
        // flash while the app is starting in front.
        <section className="reader" aria-hidden="true" />
      ) : accounts.length === 0 ? (
        <section className="reader welcome">
          <div className="welcome-card">
            <div className="welcome-mark app-mark">
              <img src={appIcon} alt="" draggable={false} />
            </div>
            <h1>{t("app.welcome.title")}</h1>
            <p>{t("app.welcome.subtitle")}</p>
            <div className="welcome-providers">
              <span>Gmail</span>
              <span>{t("providers.qq.name")}</span>
              <span>{t("providers.163.name")}</span>
            </div>
            <button className="primary large" onClick={addAccount}>
              <PlusIcon size={17} /> {t("app.welcome.addAccount")}
            </button>
            <small>{t("app.welcome.credentials")}</small>
          </div>
        </section>
      ) : (
        <Reader
          detail={detail}
          loading={detailLoading}
          bodies={bodies}
          bodyLoading={bodyLoading}
          bodyErrors={bodyErrors}
          onLoadBody={onLoadBody}
          onRetryBody={retryBody}
          onToggleStar={(message) => void toggleStar(message)}
          onToggleUnread={(message) => void toggleUnread(message)}
          onDelete={(message) => void deleteMessage(message)}
          onReply={(message) => void openComposerFor(message, "reply")}
          onReplyAll={(message) => void openComposerFor(message, "all")}
          onForward={(message) => void openComposerFor(message, "forward")}
          onWriteDraft={(message) => void writeDraft(message)}
          writingDraft={openingDraft}
          draftMode={draftMode}
          spamMode={spamMode}
          showRestore={showRestore}
          onArchive={() => void moveOpenThread("archive", i18n.t("app.toast.archived"))}
          onMoveTo={moveOpenThreadToFolder}
          onSpam={() =>
            void moveOpenThread(
              spamMode ? "inbox" : "spam",
              spamMode ? i18n.t("app.toast.notSpamRestored") : i18n.t("app.toast.markedSpam"),
            )
          }
          onRestoreInbox={() => void moveOpenThread("inbox", i18n.t("app.toast.restoredInbox"))}
          mailboxes={mailboxes}
          onEnableImages={enableImages}
          translated={threadTranslated}
          translateOffered={translateOffered}
          translateTarget={translateTarget}
          onToggleTranslate={toggleTranslation}
          onTranslateError={showToast}
          translationRevision={translationRevision}
          aiAvailable={aiAvailable}
          onAiStatusRefresh={refreshAiAvailability}
          onOpenSettings={() => openSettings("translate")}
        />
      )}

      {settingsOpen ? (
        <SettingsModal
          localePreference={localePreference}
          onLocaleChange={changeLocalePreference}
          themePreference={themePreference}
          onThemeChange={changeThemePreference}
          target={translateTarget}
          onChange={changeTranslateTarget}
          initialSection={settingsSection}
          onClose={() => setSettingsOpen(false)}
          onAiChanged={handleAiChanged}
          onAccountsChanged={() => {
            void refreshAccounts();
            void refreshMailboxes();
          }}
          onFoldersChanged={() => {
            void refreshMailboxes();
          }}
          onAccountRemoved={() => {
            // The account is gone: drop the selection that pointed at it.
            setSelection({ kind: "unified" });
            setSelectedThreadId(null);
            setDetail(null);
            void refreshAccounts();
            void refreshMailboxes();
          }}
        />
      ) : null}

      <AddAccountModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onAdded={(account) => void handleAccountAdded(account)}
        onOpenSettings={() => {
          setAddOpen(false);
          openSettings("accounts");
        }}
      />

      <ExportAccountsModal
        open={exportOpen}
        accountCount={accounts.length}
        onClose={() => setExportOpen(false)}
      />

      <ImportAccountsModal
        file={importFile}
        onClose={() => setImportFile(null)}
        onImported={handleAccountsImported}
      />

      <Composer
        seed={composer}
        accounts={accounts}
        onClose={(info) => {
          setComposer(null);
          if (info?.discarded) {
            setSelectedThreadId(null);
            setDetail(null);
          } else if (selectedRef.current != null) {
            // A draft save can change the thread's subject, preview and body;
            // pull it again instead of leaving the pre-save copy on screen.
            void loadThread(selectedRef.current, { silent: true });
          }
          scheduleRefresh();
        }}
        onSent={(info) => {
          setComposer(null);
          if (detail?.messages.some((message) => message.isDraft)) {
            setSelectedThreadId(null);
            setDetail(null);
          }
          const warning = noticeText(info.warning);
          if (warning) {
            showToast(warning);
          } else if (info.accepted.length) {
            const names = joinNames(info.accepted.slice(0, 2), currentLocale());
            const more =
              info.accepted.length > 2
                ? i18n.t("app.toast.sentToMore", { count: info.accepted.length })
                : "";
            showToast(i18n.t("app.toast.sentTo", { names }) + more);
          } else {
            showToast(i18n.t("app.toast.sent"));
          }
          void refreshThreads(false);
          void refreshMailboxes();
        }}
      />

      {renameAccount && (
        <RenameAccountModal
          account={renameAccount}
          onClose={() => setRenameAccount(null)}
          onDone={() => {
            setRenameAccount(null);
            void refreshAccounts();
            showToast(i18n.t("app.toast.accountRenamed"));
          }}
        />
      )}

      {reauthAccount && (
        <ReauthModal
          account={reauthAccount}
          onClose={() => setReauthAccount(null)}
          onDone={() => {
            const email = reauthAccount.email;
            setReauthAccount(null);
            void refreshAccounts();
            showToast(i18n.t("app.toast.reauthUpdated", { email }));
          }}
        />
      )}

      {confirmRequest && (
        <div
          className="modal-overlay"
          ref={confirmOverlayRef}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) answerConfirm(false);
          }}
        >
          <div
            className="modal confirm-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-modal-title"
          >
            <header className="modal-header">
              <div className="modal-title">
                <h2 id="confirm-modal-title">{confirmRequest.title}</h2>
              </div>
            </header>
            <p className="confirm-message">{confirmRequest.message}</p>
            <footer className="modal-footer">
              <span />
              <div className="modal-buttons">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => answerConfirm(false)}
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  className="primary danger"
                  autoFocus
                  onClick={() => answerConfirm(true)}
                >
                  {confirmRequest.confirmLabel}
                </button>
              </div>
            </footer>
          </div>
        </div>
      )}

      <Toast message={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
