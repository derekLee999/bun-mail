import type { Account, Mailbox, MailboxRole } from "@shared/types";
import {
  ArchiveIcon,
  FileIcon,
  InboxIcon,
  MailIcon,
  PlusIcon,
  RefreshIcon,
  SendIcon,
  SpamIcon,
  TrashIcon,
} from "./Icons.tsx";
import { sameSelection, type Selection } from "../types.ts";
import { mailboxDisplayName } from "../lib/format.ts";

interface SidebarProps {
  accounts: Account[];
  mailboxes: Mailbox[];
  selection: Selection;
  onSelect: (selection: Selection) => void;
  onAddAccount: () => void;
  onReconnect: (account: Account) => void;
  onRemove: (account: Account) => void;
  onReauth: (account: Account) => void;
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

const STATUS_LABEL: Record<Account["status"]["state"], string> = {
  idle: "已同步",
  syncing: "同步中",
  connecting: "连接中",
  error: "连接失败",
  auth: "需要重新认证",
  offline: "离线",
};

export default function Sidebar({
  accounts,
  mailboxes,
  selection,
  onSelect,
  onAddAccount,
  onReconnect,
  onRemove,
  onReauth,
}: SidebarProps) {
  const unifiedUnread = mailboxes
    .filter((box) => box.role === "inbox")
    .reduce((sum, box) => sum + (box.unread ?? 0), 0);

  return (
    <aside className="sidebar">
      <div className="brand" data-tauri-drag-region="deep">
        <div className="brand-mark">
          <MailIcon size={18} />
        </div>
        <div className="brand-text">
          <strong>Bun Mail</strong>
          <span>本地优先 · 多账号</span>
        </div>
        <button className="icon-button" title="添加邮箱账号" onClick={onAddAccount}>
          <PlusIcon size={17} />
        </button>
      </div>

      <button
        className={`nav-item ${selection.kind === "unified" ? "active" : ""}`}
        onClick={() => onSelect({ kind: "unified" })}
      >
        <InboxIcon size={17} />
        <span>统一收件箱</span>
        {unifiedUnread > 0 && <span className="count">{unifiedUnread}</span>}
      </button>

      <div className="sidebar-scroll">
        {accounts.length === 0 && (
          <div className="sidebar-empty">
            还没有账号。
            <button className="link" onClick={onAddAccount}>
              添加第一个邮箱
            </button>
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

          return (
            <section className="account" key={account.id}>
              <header
                className={`account-header ${
                  sameSelection(selection, { kind: "account", accountId: account.id })
                    ? "selected"
                    : ""
                }`}
                onClick={() => onSelect({ kind: "account", accountId: account.id })}
              >
                <span className="account-dot" style={{ background: account.color }} />
                <div className="account-meta">
                  <span className="account-name">
                    {account.displayName || account.email.split("@")[0]}
                  </span>
                  <span className="account-email">{account.email}</span>
                </div>
                <span
                  className={`status-dot status-${account.status.state}`}
                  title={[
                    account.status.message || STATUS_LABEL[account.status.state],
                    account.status.mode === "idle"
                      ? "IMAP IDLE 实时"
                      : account.status.mode === "polling"
                        ? "轮询"
                        : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                />
                <div className="account-actions" onClick={(event) => event.stopPropagation()}>
                  <button
                    className="icon-button small"
                    title="重新连接"
                    onClick={() => onReconnect(account)}
                  >
                    <RefreshIcon size={14} />
                  </button>
                  <button
                    className="icon-button small danger"
                    title="移除账号"
                    onClick={() => onRemove(account)}
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
              </header>

              <div className="mailbox-list">
                {visible.length === 0 && (
                  <div className="mailbox-hint">
                    {account.status.state === "syncing" ? "正在同步文件夹…" : "暂无文件夹"}
                  </div>
                )}
                {[...visible, ...extra].map((box) => (
                  <button
                    key={box.path}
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
                    <span className="mailbox-name">{mailboxDisplayName(box)}</span>
                    {(box.unread ?? 0) > 0 && <span className="count">{box.unread}</span>}
                  </button>
                ))}
                {custom.length > extra.length && (
                  <div className="mailbox-hint">还有 {custom.length - extra.length} 个文件夹</div>
                )}
              </div>

              {account.status.state === "error" || account.status.state === "auth" ? (
                <div className="account-error">
                  <span>{account.status.message || "连接失败"}</span>
                  {account.status.state === "auth" && (
                    <button className="reauth-inline" onClick={() => onReauth(account)}>
                      更新授权码
                    </button>
                  )}
                </div>
              ) : null}

              {accountUnread > 0 ? <span className="sr-only">{accountUnread} 封未读</span> : null}
            </section>
          );
        })}
      </div>

      <div className="sidebar-footer">
        <span>只收信 · 本地缓存</span>
        <span className="muted">v0.1</span>
      </div>
    </aside>
  );
}