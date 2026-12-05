import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import type { ThreadSummary } from "@shared/types";
import { listDate, participantsLabel } from "../lib/format.ts";
import { groupThreadsByDate } from "../lib/thread-groups.ts";
import type { ListAction } from "../lib/thread-actions.ts";
import {
  ArchiveIcon,
  EditIcon,
  FolderIcon,
  InboxIcon,
  MailIcon,
  MailOpenIcon,
  PaperclipIcon,
  SpamIcon,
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
  /** Rows picked for a batch action; the list never changes it itself. */
  selectedIds: Set<number>;
  /** ⌘/Ctrl+click and the row checkbox. */
  onToggleSelect: (id: number) => void;
  /** Shift+click: the range from the anchor row to this one. */
  onRangeSelect: (id: number) => void;
  /** The current folder is Spam: offer "这不是垃圾" instead. */
  spamMode: boolean;
  /** The current folder is Trash: offer "恢复到收件箱". */
  showRestore: boolean;
  /** One batch action on the rows the context menu stands for. */
  onListAction: (action: ListAction, threadIds: number[]) => void;
  /** Ask the app for the folder list of these rows. */
  onOpenMoveMenu: (threadIds: number[], x: number, y: number) => void;
}

interface ThreadMenu {
  thread: ThreadSummary;
  x: number;
  y: number;
}

// The menu is positioned before it is rendered, so keep a conservative box
// size and clamp its origin inside the window instead of letting it overflow.
const MENU_WIDTH = 200;
const MENU_ITEM_HEIGHT = 33;
const MENU_SEPARATOR_HEIGHT = 9;
const MENU_LABEL_HEIGHT = 24;
const MENU_PADDING = 12;
/** A long menu scrolls instead of growing past the window. */
const MENU_MAX_HEIGHT = 420;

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
  selectedIds,
  onToggleSelect,
  onRangeSelect,
  spamMode,
  showRestore,
  onListAction,
  onOpenMoveMenu,
}: ThreadListProps) {
  // 今天 / 昨天 / 本周 / 月份分组；列表本身按时间倒序，分组顺序自然成立。
  const groups = useMemo(() => groupThreadsByDate(threads), [threads]);
  const [menu, setMenu] = useState<ThreadMenu | null>(null);
  /** Shift held on the last checkbox click; read by the change handler. */
  const shiftClickRef = useRef(false);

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

  const onRowClick = (event: ReactMouseEvent<HTMLButtonElement>, id: number) => {
    if (event.metaKey || event.ctrlKey) {
      onToggleSelect(id);
      return;
    }
    if (event.shiftKey) {
      onRangeSelect(id);
      return;
    }
    onSelect(id);
  };

  const openMenu = (event: ReactMouseEvent<HTMLElement>, thread: ThreadSummary) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ thread, x: event.clientX, y: event.clientY });
  };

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

  // A right-click on a selected row stands for the whole selection; on any
  // other row it stands for that conversation alone.
  const menuIds = menu
    ? selectedIds.has(menu.thread.id)
      ? [...selectedIds]
      : [menu.thread.id]
    : [];
  const menuActsOnSelection = menuIds.length > 1;
  const runAction = (action: ListAction) => {
    setMenu(null);
    onListAction(action, menuIds);
  };
  const spamLabel = spamMode ? "这不是垃圾" : "标记为垃圾";
  const deleteLabel = trashMode ? "彻底删除" : "删除";
  const menuItems = draftMode ? 3 : 7 + (showRestore ? 1 : 0);
  const menuHeight =
    menuItems * MENU_ITEM_HEIGHT +
    2 * MENU_SEPARATOR_HEIGHT +
    MENU_PADDING +
    (menuActsOnSelection && !draftMode ? MENU_LABEL_HEIGHT : 0);
  const menuLeft = menu
    ? Math.max(8, Math.min(menu.x, window.innerWidth - MENU_WIDTH - 8))
    : 0;
  const menuTop = menu
    ? Math.max(
        8,
        Math.min(menu.y, window.innerHeight - Math.min(menuHeight, MENU_MAX_HEIGHT) - 8),
      )
    : 0;

  return (
    <div className={`thread-list ${selectedIds.size ? "has-selection" : ""}`}>
      {groups.map((group) => (
        <Fragment key={group.label}>
          <div className="thread-group-label" role="heading" aria-level={2}>
            {group.label}
          </div>
          {group.threads.map((thread) => {
            const redFlagged =
              thread.accountProvider === "163" && thread.hasStarred;
            const checked = selectedIds.has(thread.id);
            return (
              <div
                className={`thread-row-wrap ${checked ? "is-checked" : ""}`}
                key={thread.id}
              >
                {/* Before the row in the DOM: its focus state can then hide
                    the avatar with a sibling selector. */}
                <input
                  type="checkbox"
                  className="thread-check"
                  checked={checked}
                  aria-label={`选择「${thread.subject || "（无主题）"}」`}
                  onClick={(event) => {
                    shiftClickRef.current = event.shiftKey;
                  }}
                  onContextMenu={(event) => openMenu(event, thread)}
                  onChange={() => {
                    const range = shiftClickRef.current;
                    shiftClickRef.current = false;
                    if (range) onRangeSelect(thread.id);
                    else onToggleSelect(thread.id);
                  }}
                />
                <button
                  className={`thread-row ${thread.id === selectedId ? "selected" : ""} ${
                    thread.hasUnread ? "unread" : ""
                  } ${redFlagged ? "red-flag" : ""} ${checked ? "multi-selected" : ""}`}
                  onClick={(event) => onRowClick(event, thread.id)}
                  onContextMenu={(event) => openMenu(event, thread)}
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
              </div>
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
            {draftMode ? (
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
                  删除
                </button>
              </>
            ) : (
              <>
                {menuActsOnSelection && (
                  <div className="move-menu-label">已选 {menuIds.length} 项</div>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="context-menu-item"
                  onClick={() => runAction("archive")}
                >
                  <ArchiveIcon size={15} />
                  归档
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="context-menu-item"
                  onClick={() => {
                    const { x, y } = menu;
                    setMenu(null);
                    onOpenMoveMenu(menuIds, x, y);
                  }}
                >
                  <FolderIcon size={15} />
                  移动到…
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="context-menu-item"
                  onClick={() => runAction(spamMode ? "notspam" : "spam")}
                >
                  {spamMode ? <InboxIcon size={15} /> : <SpamIcon size={15} />}
                  {spamLabel}
                </button>
                {showRestore && (
                  <button
                    type="button"
                    role="menuitem"
                    className="context-menu-item"
                    onClick={() => runAction("restore")}
                  >
                    <InboxIcon size={15} />
                    恢复到收件箱
                  </button>
                )}
                <div className="context-menu-separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="context-menu-item"
                  onClick={() => runAction("read")}
                >
                  <MailOpenIcon size={15} />
                  标为已读
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="context-menu-item"
                  onClick={() => runAction("unread")}
                >
                  <MailIcon size={15} />
                  标为未读
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="context-menu-item"
                  onClick={() => runAction("star")}
                >
                  <StarIcon size={15} />
                  星标
                </button>
                <div className="context-menu-separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="context-menu-item danger"
                  onClick={() => runAction("delete")}
                >
                  <TrashIcon size={15} />
                  {deleteLabel}
                </button>
              </>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
