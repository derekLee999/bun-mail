import { Fragment, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { ThreadSummary } from "@shared/types";
import { listDate, participantsLabel } from "../lib/format.ts";
import { groupThreadsByDate } from "../lib/thread-groups.ts";
import {
  EditIcon,
  InboxIcon,
  MailIcon,
  MailOpenIcon,
  PaperclipIcon,
  StarIcon,
  TrashIcon,
} from "./Icons.tsx";
import Avatar from "./Avatar.tsx";
import redFlag from "../assets/red-flag.png";

interface ThreadListProps {
  threads: ThreadSummary[];
  total: number;
  loading: boolean;
  selectedId: number | null;
  showAccount: boolean;
  onSelect: (id: number) => void;
  onLoadMore: () => void;
  onSetUnread: (thread: ThreadSummary, unread: boolean) => void;
  onDelete: (thread: ThreadSummary) => void;
  /** The current folder is Drafts: offer "写邮件" as the first action. */
  draftMode: boolean;
  /** The current folder is Trash: delete is permanent. */
  trashMode: boolean;
  writingDraft: boolean;
  onWriteDraft: (thread: ThreadSummary) => void;
  emptyTitle: string;
  emptyHint?: string;
}

interface ThreadMenu {
  thread: ThreadSummary;
  x: number;
  y: number;
}

// The menu is positioned before it is rendered, so keep a conservative box
// size and clamp its origin inside the window instead of letting it overflow.
const MENU_WIDTH = 200;
const MENU_HEIGHT = 118;
const DRAFT_MENU_HEIGHT = 160;

export default function ThreadList({
  threads,
  total,
  loading,
  selectedId,
  showAccount,
  onSelect,
  onLoadMore,
  onSetUnread,
  onDelete,
  draftMode,
  trashMode,
  writingDraft,
  onWriteDraft,
  emptyTitle,
  emptyHint,
}: ThreadListProps) {
  // 今天 / 昨天 / 本周 / 月份分组；列表本身按时间倒序，分组顺序自然成立。
  const groups = useMemo(() => groupThreadsByDate(threads), [threads]);
  const [menu, setMenu] = useState<ThreadMenu | null>(null);

  // A click anywhere else, a scroll, a resize or Escape dismisses the menu,
  // matching the account menu in the sidebar.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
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
  }, [menu]);

  // A refresh can replace the row object or remove it entirely. Keep the
  // open menu tied to the current row so its label and actions stay accurate,
  // and drop it if the conversation is no longer in the list.
  useEffect(() => {
    if (!menu) return;
    const current = threads.find((thread) => thread.id === menu.thread.id);
    if (!current) {
      setMenu(null);
    } else if (current !== menu.thread) {
      setMenu({ ...menu, thread: current });
    }
  }, [menu, threads]);

  if (!loading && threads.length === 0) {
    return (
      <div className="list-empty">
        <div className="empty-icon">
          <InboxIcon size={30} />
        </div>
        <h2>{emptyTitle}</h2>
        {emptyHint && <p>{emptyHint}</p>}
      </div>
    );
  }

  const menuLeft = menu
    ? Math.max(8, Math.min(menu.x, window.innerWidth - MENU_WIDTH - 8))
    : 0;
  const menuTop = menu
    ? Math.max(
        8,
        Math.min(
          menu.y,
          window.innerHeight - (draftMode ? DRAFT_MENU_HEIGHT : MENU_HEIGHT) - 8,
        ),
      )
    : 0;

  return (
    <div className="thread-list">
      {groups.map((group) => (
        <Fragment key={group.label}>
          <div className="thread-group-label" role="heading" aria-level={2}>
            {group.label}
          </div>
          {group.threads.map((thread) => {
            const redFlagged =
              thread.accountProvider === "163" && thread.hasStarred;
            return (
              <button
                key={thread.id}
                className={`thread-row ${thread.id === selectedId ? "selected" : ""} ${
                  thread.hasUnread ? "unread" : ""
                } ${redFlagged ? "red-flag" : ""}`}
                onClick={() => onSelect(thread.id)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setMenu({ thread, x: event.clientX, y: event.clientY });
                }}
              >
                <span className="thread-avatar">
                  <Avatar person={thread.participants[0]} size={27} />
                  {thread.hasUnread && <span className="thread-unread" />}
                </span>
                <div className="thread-body">
                  <div className="thread-top">
                    <span className="thread-people">
                      {participantsLabel(thread.participants, 3)}
                    </span>
                    <span className="thread-flags">
                      {thread.hasStarred &&
                        (thread.accountProvider === "163" ? (
                          <img
                            className="thread-red-flag"
                            src={redFlag}
                            width={12}
                            height={13}
                            alt="红旗"
                            draggable={false}
                          />
                        ) : (
                          <StarIcon size={13} filled className="star" />
                        ))}
                      {thread.hasAttachment && <PaperclipIcon size={13} />}
                    </span>
                    <span className="thread-date">{listDate(thread.lastDate)}</span>
                  </div>
                  <div className="thread-line">
                    <span className="thread-subject">{thread.subject}</span>
                    {thread.messageCount > 1 && (
                      <span className="thread-count">{thread.messageCount}</span>
                    )}
                    <span className="thread-preview">
                      {thread.snippet || (showAccount ? thread.accountEmail : "")}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </Fragment>
      ))}

      {loading && (
        <div className="list-skeleton">
          {[0, 1, 2].map((index) => (
            <div className="skeleton-row" key={index}>
              <span className="skeleton skeleton-avatar" />
              <div className="skeleton-lines">
                <span className="skeleton skeleton-line short" />
                <span className="skeleton skeleton-line" />
              </div>
            </div>
          ))}
        </div>
      )}

      {!loading && threads.length < total && (
        <button className="load-more" onClick={onLoadMore}>
          加载更多（{threads.length}/{total}）
        </button>
      )}

      {menu &&
        createPortal(
          <div
            className="account-context-menu thread-context-menu"
            style={{ left: menuLeft, top: menuTop }}
            role="menu"
            aria-label="邮件操作"
            onMouseDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
          >
            {draftMode && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="context-menu-item"
                  disabled={writingDraft}
                  onClick={() => {
                    const thread = menu.thread;
                    setMenu(null);
                    onWriteDraft(thread);
                  }}
                >
                  <EditIcon size={15} />
                  {writingDraft ? "正在打开…" : "写邮件"}
                </button>
                <div className="context-menu-separator" />
              </>
            )}
            <button
              type="button"
              role="menuitem"
              className="context-menu-item"
              onClick={() => {
                const thread = menu.thread;
                setMenu(null);
                onSetUnread(thread, !thread.hasUnread);
              }}
            >
              {menu.thread.hasUnread ? (
                <MailOpenIcon size={15} />
              ) : (
                <MailIcon size={15} />
              )}
              {menu.thread.hasUnread ? "设为已读" : "标记为未读"}
            </button>
            <div className="context-menu-separator" />
            <button
              type="button"
              role="menuitem"
              className="context-menu-item danger"
              onClick={() => {
                const thread = menu.thread;
                setMenu(null);
                onDelete(thread);
              }}
            >
              <TrashIcon size={15} />
              {trashMode ? "彻底删除" : "删除"}
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}
