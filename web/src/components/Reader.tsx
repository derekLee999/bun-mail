import { useEffect, useMemo, useState } from "react";
import DOMPurify from "dompurify";
import type { MessageBody, MessageDetail, ThreadDetail } from "@shared/types";
import { API_BASE } from "../api.ts";
import { fullDate, initialsFor, personLabel } from "../lib/format.ts";
import {
  DownloadIcon,
  ImageIcon,
  PaperclipIcon,
  ReplyIcon,
  StarIcon,
  TrashIcon,
} from "./Icons.tsx";

interface ReaderProps {
  detail: ThreadDetail | null;
  loading: boolean;
  bodies: Record<number, MessageBody>;
  bodyLoading: Record<number, boolean>;
  onLoadBody: (messageId: number) => void;
  onToggleStar: (message: MessageDetail) => void;
  onToggleUnread: (message: MessageDetail) => void;
  onDelete: (message: MessageDetail) => void;
  onReply: (message: MessageDetail) => void;
  onEnableImages: (message: MessageDetail) => void;
}

function avatarColor(seed: string): string {
  const palette = ["#e5484d", "#f76b15", "#d4a72c", "#30a46c", "#0091ff", "#6e56cf", "#ab4aba"];
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return palette[hash % palette.length];
}

function prepareHtml(html: string, showImages: boolean): { html: string; blocked: number } {
  const sanitized = DOMPurify.sanitize(html, {
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "input", "button", "link", "meta"],
    FORBID_ATTR: ["srcset", "ping"],
    ADD_ATTR: ["target"],
  });
  const doc = new DOMParser().parseFromString(sanitized, "text/html");
  let blocked = 0;
  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") ?? "";
    if (/^https?:/i.test(src)) {
      if (!showImages) {
        img.setAttribute("data-blocked-src", src);
        img.removeAttribute("src");
        img.setAttribute("alt", img.getAttribute("alt") || "已阻止的远程图片");
        blocked += 1;
      } else {
        // Remote images are proxied through the local Bun server: it avoids
        // Tauri/WKWebView ATS blocking plain-http images and strips cookies
        // and referrer from the request.
        img.setAttribute(
          "src",
          `${API_BASE}/api/image?url=${encodeURIComponent(src)}`,
        );
      }
    }
    img.setAttribute("loading", "lazy");
  });
  doc.querySelectorAll("a").forEach((anchor) => {
    anchor.setAttribute("target", "_blank");
    anchor.setAttribute("rel", "noreferrer noopener");
  });
  return { html: doc.body.innerHTML, blocked };
}

function MessageBodyView({
  body,
  initialShowImages,
  onEnableImages,
}: {
  body: MessageBody | null;
  initialShowImages: boolean;
  onEnableImages: () => void;
}) {
  const [showImages, setShowImages] = useState(initialShowImages);

  useEffect(() => {
    if (initialShowImages) setShowImages(true);
  }, [initialShowImages]);
  const prepared = useMemo(
    () => (body?.html ? prepareHtml(body.html, showImages) : null),
    [body?.html, showImages],
  );

  if (!body) {
    return (
      <div className="body-loading">
        <span className="spinner" /> 正在从服务器加载正文…
      </div>
    );
  }

  return (
    <div className="message-body">
      {prepared?.blocked ? (
        <div className="images-blocked">
          <ImageIcon size={15} />
          <span>已阻止 {prepared.blocked} 张远程图片</span>
          <button
            className="link"
            onClick={() => {
              setShowImages(true);
              onEnableImages();
            }}
          >
            显示图片
          </button>
        </div>
      ) : null}
      {prepared ? (
        <div
          className="mail-html"
          dangerouslySetInnerHTML={{ __html: prepared.html }}
        />
      ) : body.text ? (
        <pre className="mail-text">{body.text}</pre>
      ) : (
        <div className="body-empty">（无正文）</div>
      )}
    </div>
  );
}

function MessageCard({
  message,
  body,
  loading,
  onLoadBody,
  onToggleStar,
  onToggleUnread,
  onDelete,
  onReply,
  onEnableImages,
  isLast,
  isFirst,
}: {
  message: MessageDetail;
  body: MessageBody | undefined;
  loading: boolean;
  onLoadBody: (messageId: number) => void;
  onToggleStar: (message: MessageDetail) => void;
  onToggleUnread: (message: MessageDetail) => void;
  onDelete: (message: MessageDetail) => void;
  onReply: (message: MessageDetail) => void;
  onEnableImages: (message: MessageDetail) => void;
  isLast: boolean;
  isFirst: boolean;
}) {
  const [expanded, setExpanded] = useState(isLast || isFirst);

  useEffect(() => {
    if (expanded && !body && !loading) onLoadBody(message.id);
  }, [expanded, body, loading, message.id, onLoadBody]);

  return (
    <article className={`message-card ${message.isUnread ? "unread" : ""}`}>
      <header className="message-head">
        <div
          className="avatar"
          style={{ background: avatarColor(message.from.address || message.from.name || "?") }}
        >
          {initialsFor(message.from)}
        </div>
        <div className="message-meta">
          <div className="message-from">
            <strong>{personLabel(message.from)}</strong>
            <span className="message-address">&lt;{message.from.address}&gt;</span>
          </div>
          <div className="message-to">
            收件人：{message.to.map(personLabel).join("、") || "（无）"}
            {message.cc.length > 0 && ` · 抄送：${message.cc.map(personLabel).join("、")}`}
          </div>
        </div>
        <div className="message-side">
          <time title={message.dateSent || message.dateReceived}>
            {fullDate(message.dateSent || message.dateReceived)}
          </time>
          <div className="message-actions">
            <button
              className={`icon-button small ${message.isStarred ? "active" : ""}`}
              title={message.isStarred ? "取消星标" : "加星标"}
              onClick={() => onToggleStar(message)}
            >
              <StarIcon size={15} filled={message.isStarred} />
            </button>
            <button
              className="icon-button small"
              title={message.isUnread ? "标为已读" : "标为未读"}
              onClick={() => onToggleUnread(message)}
            >
              <span className={`unread-toggle ${message.isUnread ? "is-unread" : ""}`} />
            </button>
            <button className="icon-button small" title="回复" onClick={() => onReply(message)}>
              <ReplyIcon size={15} />
            </button>
            <button
              className="icon-button small danger"
              title="删除"
              onClick={() => onDelete(message)}
            >
              <TrashIcon size={15} />
            </button>
          </div>
        </div>
      </header>

      {expanded || body ? (
        <MessageBodyView
          body={body ?? null}
          initialShowImages={message.showImages}
          onEnableImages={() => onEnableImages(message)}
        />
      ) : (
        <button
          className="expand-body"
          onClick={() => setExpanded(true)}
          disabled={loading}
        >
          {loading ? "正在加载正文…" : "展开正文"}
        </button>
      )}

      {message.attachments.length > 0 && (
        <div className="attachments">
          <div className="attachments-label">
            <PaperclipIcon size={14} /> {message.attachments.length} 个附件
          </div>
          <div className="attachment-list">
            {message.attachments.map((att) => (
              <a
                key={att.id}
                className="attachment"
                href={`${API_BASE}/api/attachments/${att.id}`}
                download={att.filename}
              >
                <DownloadIcon size={15} />
                <span className="attachment-name">{att.filename}</span>
                <span className="attachment-size">{formatBytes(att.size)}</span>
              </a>
            ))}
          </div>
        </div>
      )}

      {isLast && <div className="message-end" />}
    </article>
  );
}

function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

export default function Reader({
  detail,
  loading,
  bodies,
  bodyLoading,
  onLoadBody,
  onToggleStar,
  onToggleUnread,
  onDelete,
  onReply,
  onEnableImages,
}: ReaderProps) {
  if (loading) {
    return (
      <section className="reader">
        <div className="reader-loading">
          <span className="spinner" /> 正在加载会话…
        </div>
      </section>
    );
  }

  if (!detail) {
    return (
      <section className="reader reader-empty">
        <div className="reader-placeholder">
          <div className="placeholder-glyph">✉</div>
          <h2>选择一封邮件</h2>
          <p>邮件会缓存在本地，断网也能查看。</p>
        </div>
      </section>
    );
  }

  const { thread, messages } = detail;
  const last = messages[messages.length - 1];

  return (
    <section className="reader">
      <header className="reader-header">
        <div className="reader-title">
          <h1>{thread.subject}</h1>
          <div className="reader-sub">
            <span className="account-pill" style={{ background: thread.accountColor }}>
              {thread.accountEmail}
            </span>
            <span>{messages.length} 封邮件</span>
          </div>
        </div>
        <div className="reader-actions">
          <button
            className="secondary"
            onClick={() => last && onReply(last)}
            disabled={!last}
          >
            <ReplyIcon size={15} /> 回复
          </button>
          <button
            className={`icon-button ${last?.isStarred ? "active" : ""}`}
            title="加星标"
            onClick={() => last && onToggleStar(last)}
            disabled={!last}
          >
            <StarIcon size={17} filled={Boolean(last?.isStarred)} />
          </button>
        </div>
      </header>

      <div className="reader-scroll">
        {messages.map((message, index) => (
          <MessageCard
            key={message.id}
            message={message}
            body={bodies[message.id]}
            loading={Boolean(bodyLoading[message.id])}
            onLoadBody={onLoadBody}
            onToggleStar={onToggleStar}
            onToggleUnread={onToggleUnread}
            onDelete={onDelete}
            onReply={onReply}
            onEnableImages={onEnableImages}
            isLast={index === messages.length - 1}
            isFirst={index === 0}
          />
        ))}
      </div>
    </section>
  );
}