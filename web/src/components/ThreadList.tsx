import type { ThreadSummary } from "@shared/types";
import { listDate, participantsLabel } from "../lib/format.ts";
import { InboxIcon, PaperclipIcon, StarIcon } from "./Icons.tsx";
import Avatar from "./Avatar.tsx";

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
      {threads.map((thread) => (
        <button
          key={thread.id}
          className={`thread-row ${thread.id === selectedId ? "selected" : ""} ${
            thread.hasUnread ? "unread" : ""
          }`}
          onClick={() => onSelect(thread.id)}
        >
          <span className="thread-avatar">
            <Avatar person={thread.participants[0]} size={38} />
            {thread.hasUnread && <span className="thread-unread" />}
          </span>
          <div className="thread-body">
            <div className="thread-top">
              <span className="thread-people">
                {participantsLabel(thread.participants, 3)}
              </span>
              <span className="thread-flags">
                {thread.hasStarred && <StarIcon size={13} filled className="star" />}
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