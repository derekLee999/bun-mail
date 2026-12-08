import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import type { Account, Mailbox, MailboxRole } from "@shared/types";
import { PROVIDERS } from "@shared/providers";
import {
  ArchiveIcon,
  CameraIcon,
  ChevronIcon,
  ComposeIcon,
  EditIcon,
  CopyIcon,
  FileIcon,
  InboxIcon,
  PlusIcon,
  RefreshIcon,
  SettingsIcon,
  SendIcon,
  SpamIcon,
  TrashIcon,
} from "./Icons.tsx";
import { useTranslation } from "react-i18next";
import { sameSelection, type Selection } from "../types.ts";
import { mailboxDisplayName } from "../lib/format.ts";
import { noticeText } from "../lib/errors.ts";
import { useCurrentLocale } from "../lib/useLocale.ts";
import {
  resolveAccountHeaderClick,
  type AccountClickGesture,
} from "../lib/account-header.ts";
import Avatar from "./Avatar.tsx";
import appIcon from "../assets/app-icon.png";
import redFlag from "../assets/red-flag.png";

interface SidebarProps {
  accounts: Account[];
  mailboxes: Mailbox[];
  selection: Selection;
  onSelect: (selection: Selection) => void;
  onAddAccount: () => void;
  onCompose: () => void;
  onReconnect: (account: Account) => void;
  onRemove: (account: Account) => void;
  onReauth: (account: Account) => void;
  onCopyAccount: (account: Account) => void;
  onChangeAvatar: (account: Account) => void;
  onChangeName: (account: Account) => void;
  onOpenSettings: () => void;
}

const ROLE_ORDER: MailboxRole[] = [
  "inbox",
  "sent",
  "drafts",
  "archive",
  "spam",
  "trash",
  "custom",
];

function roleIcon(role: MailboxRole) {
  switch (role) {
    case "inbox":
      return <InboxIcon size={15} />;
    case "sent":
      return <SendIcon size={15} />;
    case "drafts":
      return <FileIcon size={15} />;
    case "archive":
      return <ArchiveIcon size={15} />;
    case "spam":
      return <SpamIcon size={15} />;
    case "trash":
      return <TrashIcon size={15} />;
    default:
      return <FileIcon size={15} />;
  }
}

const COLLAPSED_ACCOUNTS_KEY = "bunmail.collapsedAccounts";

function loadCollapsedAccounts(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_ACCOUNTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function persistCollapsedAccounts(accountIds: Set<string>) {
  try {
    localStorage.setItem(COLLAPSED_ACCOUNTS_KEY, JSON.stringify([...accountIds]));
  } catch {
    // localStorage can be unavailable; collapse still works for this session
  }
}

/** i18n keys; the account header phrases them. */
const STATUS_LABEL: Record<Account["status"]["state"], string> = {
  idle: "sidebar.status.idle",
  syncing: "sidebar.status.syncing",
  connecting: "sidebar.status.connecting",
  error: "sidebar.status.error",
  auth: "sidebar.status.auth",
  offline: "sidebar.status.offline",
};

export default function Sidebar({
  accounts,
  mailboxes,
  selection,
  onSelect,
  onAddAccount,
  onCompose,
  onReconnect,
  onRemove,
  onReauth,
  onCopyAccount,
  onChangeAvatar,
  onChangeName,
  onOpenSettings,
}: SidebarProps) {
  const { t } = useTranslation();
  const locale = useCurrentLocale();
  const [collapsedAccounts, setCollapsedAccounts] = useState<Set<string>>(
    loadCollapsedAccounts,
  );
  const [contextMenu, setContextMenu] = useState<{
    account: Account;
    x: number;
    y: number;
  } | null>(null);

  const unifiedUnread = mailboxes
    .filter((box) => box.role === "inbox")
    .reduce((sum, box) => sum + (box.unread ?? 0), 0);

  const toggleCollapsed = useCallback((accountId: string) => {
    setCollapsedAccounts((previous) => {
      const next = new Set(previous);
      if (next.has(accountId)) next.delete(accountId);
      else next.add(accountId);
      persistCollapsedAccounts(next);
      return next;
    });
  }, []);

  const setAccountCollapsed = useCallback((accountId: string, collapsed: boolean) => {
    setCollapsedAccounts((previous) => {
      if (previous.has(accountId) === collapsed) return previous;
      const next = new Set(previous);
      if (collapsed) next.add(accountId);
      else next.delete(accountId);
      persistCollapsedAccounts(next);
      return next;
    });
  }, []);

  // Collapse state at the start of the current click gesture; see
  // resolveAccountHeaderClick for the single click / double-click rules.
  const accountGestureRef = useRef<AccountClickGesture | null>(null);

  const handleAccountHeaderClick = (
    event: ReactMouseEvent<HTMLElement>,
    account: Account,
    inboxBox?: Mailbox,
  ) => {
    const result = resolveAccountHeaderClick(
      accountGestureRef.current,
      event.detail,
      account.id,
      !collapsedAccounts.has(account.id),
    );
    accountGestureRef.current = result.gesture;
    setAccountCollapsed(account.id, result.collapse);

    // Selecting an account opens its inbox directly instead of a separate
    // "all mail for this account" view.
    onSelect(
      inboxBox
        ? {
            kind: "mailbox",
            accountId: account.id,
            path: inboxBox.path,
            role: "inbox",
          }
        : { kind: "account", accountId: account.id },
    );
  };

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [contextMenu]);

  return (
    <aside className="sidebar">
      <div className="brand" data-tauri-drag-region="deep">
        <div className="brand-mark app-mark">
          <img src={appIcon} alt="" draggable={false} />
        </div>
        <div className="brand-text">
          <strong>Bun Mail</strong>
          <span>{t("sidebar.brand.tagline")}</span>
        </div>
        <button
          className="icon-button brand-compose"
          title={t("sidebar.compose")}
          onClick={onCompose}
        >
          <ComposeIcon size={17} />
        </button>
      </div>

      <button
        className={`nav-item ${selection.kind === "unified" ? "active" : ""}`}
        onClick={() => onSelect({ kind: "unified" })}
      >
        <InboxIcon size={17} />
        <span>{t("sidebar.unifiedInbox")}</span>
        {unifiedUnread > 0 && <span className="count">{unifiedUnread}</span>}
      </button>

      <div className="sidebar-scroll">
        {accounts.length === 0 && (
          <div className="sidebar-empty">
            {t("sidebar.empty")}
          </div>
        )}

        {accounts.map((account) => {
          const boxes = mailboxes
            .filter((box) => box.accountId === account.id)
            .sort((a, b) => {
              const rank = ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role);
              return rank !== 0 ? rank : a.name.localeCompare(b.name);
            });
          const custom = boxes.filter((box) => box.role === "custom");
          const visible = boxes.filter(
            (box) => box.role !== "custom" && box.role !== "all",
          );
          const extra = custom.slice(0, 8);
          const accountUnread = boxes
            .filter((box) => box.role === "inbox")
            .reduce((sum, box) => sum + (box.unread ?? 0), 0);

          const isCollapsed = collapsedAccounts.has(account.id);
          // Selecting the account header opens its inbox, if it has one.
          const inboxBox = boxes.find((box) => box.role === "inbox");
          const headerSelected =
            "accountId" in selection && selection.accountId === account.id;
          const state = account.status.state;
          const busy = state === "syncing" || state === "connecting";
          const problem = state === "error" || state === "auth";
          const statusTitle = [
            noticeText(account.status.message) || t(STATUS_LABEL[state]),
            account.status.mode === "idle"
              ? t("sidebar.mode.idle")
              : account.status.mode === "polling"
                ? t("sidebar.mode.polling")
                : null,
          ]
            .filter(Boolean)
            .join(" · ");

          return (
            <section className="account" key={account.id}>
              <header
                className={`account-header ${headerSelected ? "selected" : ""} state-${state}`}
                title={t(
                  isCollapsed ? "sidebar.account.expandTitle" : "sidebar.account.collapseTitle",
                )}
                onClick={(event) => handleAccountHeaderClick(event, account, inboxBox)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  const width = 188;
                  const height = 250;
                  setContextMenu({
                    account,
                    x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
                    y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8)),
                  });
                }}
              >
                <span
                  className={`account-avatar-wrap ${busy ? "is-busy" : ""}`}
                  title={statusTitle}
                >
                  {account.avatar ? (
                    <Avatar
                      className="account-avatar"
                      person={{ name: account.displayName, address: account.email }}
                      src={account.avatar}
                      size={22}
                    />
                  ) : (
                    <span className="account-dot" style={{ background: account.color }} />
                  )}
                  {problem && <span className="account-status-badge is-problem" />}
                  {state === "offline" && <span className="account-status-badge is-offline" />}
                </span>
                <div className="account-meta">
                  <span className="account-name">
                    {account.displayName || account.email.split("@")[0]}
                  </span>
                  <span className="account-email">{account.email}</span>
                </div>
                <div className="account-actions" onClick={(event) => event.stopPropagation()}>
                  <button
                    className="icon-button small"
                    title={t("sidebar.account.refresh")}
                    onClick={() => onReconnect(account)}
                  >
                    <RefreshIcon size={14} />
                  </button>
                  <button
                    className="icon-button small chevron"
                    title={t(isCollapsed ? "sidebar.folders.expand" : "sidebar.folders.collapse")}
                    onClick={() => toggleCollapsed(account.id)}
                  >
                    <ChevronIcon
                      size={14}
                      className={isCollapsed ? "is-collapsed" : ""}
                    />
                  </button>
                </div>
              </header>

              {!isCollapsed && (
              <div className="mailbox-list">
                {visible.length === 0 && (
                  <div className="mailbox-hint">
                    {t(
                      account.status.state === "syncing"
                        ? "sidebar.folders.syncing"
                        : "sidebar.folders.none",
                    )}
                  </div>
                )}
                {[...visible, ...extra].map((box) => (
                  <Fragment key={box.path}>
                    <button
                      className={`mailbox-item ${
                        sameSelection(selection, {
                          kind: "mailbox",
                          accountId: account.id,
                          path: box.path,
                          role: box.role,
                        })
                          ? "active"
                          : ""
                      }`}
                      onClick={() =>
                        onSelect({
                          kind: "mailbox",
                          accountId: account.id,
                          path: box.path,
                          role: box.role,
                        })
                      }
                      title={box.path}
                    >
                      {roleIcon(box.role)}
                      <span className="mailbox-name">{mailboxDisplayName(box, locale)}</span>
                      {(box.unread ?? 0) > 0 && <span className="count">{box.unread}</span>}
                    </button>
                    {account.provider === "163" && box.role === "inbox" && (
                      <button
                        className={`mailbox-item flag-item ${
                          sameSelection(selection, {
                            kind: "flagged",
                            accountId: account.id,
                          })
                            ? "active"
                            : ""
                        }`}
                        onClick={() =>
                          onSelect({ kind: "flagged", accountId: account.id })
                        }
                        title={t("sidebar.flagged.title")}
                      >
                        <img
                          className="red-flag-icon"
                          src={redFlag}
                          width={14}
                          height={15}
                          alt=""
                          draggable={false}
                        />
                        <span className="mailbox-name">{t("sidebar.flagged.name")}</span>
                      </button>
                    )}
                  </Fragment>
                ))}
                {custom.length > extra.length && (
                  <div className="mailbox-hint">
                    {t("sidebar.folders.more", { count: custom.length - extra.length })}
                  </div>
                )}
              </div>
              )}

              {!isCollapsed &&
              (account.status.state === "error" || account.status.state === "auth") ? (
                <div className="account-error">
                  <span>
                    {noticeText(account.status.message) || t("sidebar.account.connectFailed")}
                  </span>
                  {account.status.state === "auth" && (
                    <button className="reauth-inline" onClick={() => onReauth(account)}>
                      {PROVIDERS[account.provider].auth === "oauth"
                        ? t("sidebar.account.reauth")
                        : t("sidebar.account.updateCode")}
                    </button>
                  )}
                </div>
              ) : null}

              {!isCollapsed && accountUnread > 0 ? (
                <span className="sr-only">{t("sidebar.account.unread", { count: accountUnread })}</span>
              ) : null}
            </section>
          );
        })}
      </div>

      <div className="sidebar-footer">
        <button
          type="button"
          className="add-account-button"
          title={t("sidebar.addAccount")}
          onClick={onAddAccount}
        >
          <PlusIcon size={15} />
          {t("sidebar.addAccount")}
        </button>
        <button
          type="button"
          className="settings-button"
          title={t("sidebar.settings")}
          aria-label={t("sidebar.settings")}
          onClick={onOpenSettings}
        >
          <SettingsIcon size={16} />
        </button>
      </div>

      {contextMenu &&
        createPortal(
          <div
            className="account-context-menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onMouseDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
          >
            <button
              className="context-menu-item"
              onClick={() => {
                toggleCollapsed(contextMenu.account.id);
                setContextMenu(null);
              }}
            >
              <ChevronIcon
                size={15}
                className={
                  collapsedAccounts.has(contextMenu.account.id) ? "is-collapsed" : ""
                }
              />
              {t(
                collapsedAccounts.has(contextMenu.account.id)
                  ? "sidebar.menu.expand"
                  : "sidebar.menu.collapse",
              )}
            </button>
            <button
              className="context-menu-item"
              onClick={() => {
                const account = contextMenu.account;
                setContextMenu(null);
                onReconnect(account);
              }}
            >
              <RefreshIcon size={15} />
              {t("sidebar.menu.refresh")}
            </button>
            <button
              className="context-menu-item"
              onClick={() => {
                const account = contextMenu.account;
                setContextMenu(null);
                onCopyAccount(account);
              }}
            >
              <CopyIcon size={15} />
              {t("sidebar.menu.copy")}
            </button>
            <button
              className="context-menu-item"
              onClick={() => {
                const account = contextMenu.account;
                setContextMenu(null);
                onChangeName(account);
              }}
            >
              <EditIcon size={15} />
              {t("sidebar.menu.rename")}
            </button>
            <button
              className="context-menu-item"
              onClick={() => {
                const account = contextMenu.account;
                setContextMenu(null);
                onChangeAvatar(account);
              }}
            >
              <CameraIcon size={15} />
              {t("sidebar.menu.avatar")}
            </button>
            <div className="context-menu-separator" />
            <button
              className="context-menu-item danger"
              onClick={() => {
                const account = contextMenu.account;
                setContextMenu(null);
                onRemove(account);
              }}
            >
              <TrashIcon size={15} />
              {t("sidebar.menu.remove")}
            </button>
          </div>,
          document.body,
        )}
    </aside>
  );
}