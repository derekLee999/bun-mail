import { Fragment, useMemo } from "react";
import type { ThreadSummary } from "@shared/types";
import { listDate, participantsLabel } from "../lib/format.ts";
import { groupThreadsByDate } from "../lib/thread-groups.ts";
import { InboxIcon, PaperclipIcon, StarIcon } from "./Icons.tsx";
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
  emptyTitle: string;
  emptyHint?: string;
}

export default function ThreadList({
  threads,
  total,
  loading,
  selectedId,
  showAccount,
  onSelect,
  onLoadMore,
  emptyTitle,
  emptyHint,
}: ThreadListProps) {
  // 今天 / 昨天 / 本周 / 月份分组；列表本身按时间倒序，分组顺序自然成立。
  const groups = useMemo(() => groupThreadsByDate(threads), [threads]);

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
    </div>
  );
}