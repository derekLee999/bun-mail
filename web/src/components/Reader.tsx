import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import DOMPurify from "dompurify";
import type {
  Attachment,
  Mailbox,
  MessageBody,
  MessageDetail,
  ThreadDetail,
} from "@shared/types";
import { targetLabel, type TranslateTarget } from "@shared/translate";
import { API_BASE, api } from "../api.ts";
import { copyText } from "../lib/clipboard.ts";
import { fullDate, personLabel } from "../lib/format.ts";
import { needsTranslation } from "../lib/translate/language.ts";
import {
  translateHtmlCached,
  translatePlainTextCached,
  translateTextCached,
} from "../lib/translate/client.ts";
import {
  buildInlineAttachmentMap,
  contentIdFromSrc,
  inlineAttachmentKey,
} from "../lib/inline-images.ts";
import { moveFolderOptions } from "../lib/thread-actions.ts";
import MoveMenu, { type MoveFolderGroup } from "../lib/move-menu.tsx";
import Avatar from "./Avatar.tsx";
import redFlag from "../assets/red-flag.png";
import {
  ArchiveIcon,
  CopyIcon,
  DownloadIcon,
  EditIcon,
  ExternalLinkIcon,
  FolderIcon,
  ForwardIcon,
  ImageIcon,
  InboxIcon,
  PaperclipIcon,
  ReplyAllIcon,
  ReplyIcon,
  SpamIcon,
  StarIcon,
  TrashIcon,
} from "./Icons.tsx";
import TranslateIcon from "./TranslateIcon.tsx";

interface ReaderProps {
  detail: ThreadDetail | null;
  loading: boolean;
  bodies: Record<number, MessageBody>;
  bodyLoading: Record<number, boolean>;
  bodyErrors: Record<number, string>;
  onLoadBody: (messageId: number) => void;
  onRetryBody: (messageId: number) => void;
  onToggleStar: (message: MessageDetail) => void;
  onToggleUnread: (message: MessageDetail) => void;
  onDelete: (message: MessageDetail) => void;
  onReply: (message: MessageDetail) => void;
  onReplyAll: (message: MessageDetail) => void;
  onForward: (message: MessageDetail) => void;
  onWriteDraft: (message: MessageDetail) => void;
  writingDraft: boolean;
  draftMode: boolean;
  /** The open view is the Spam folder: offer "这不是垃圾" instead. */
  spamMode: boolean;
  /** The open view is Trash: offer "恢复到收件箱". */
  showRestore: boolean;
  onArchive: () => void;
  onMoveTo: (path: string) => void;
  onSpam: () => void;
  onRestoreInbox: () => void;
  /** Every folder of every account; the popover keeps the thread's own. */
  mailboxes: Mailbox[];
  onEnableImages: (message: MessageDetail) => void;
  translated: boolean;
  translateOffered: boolean;
  translateTarget: TranslateTarget;
  onToggleTranslate: () => void;
  onTranslateError: (message: string) => void;
  translationRevision: number;
}


interface PreparedHtml {
  html: string;
  blocked: number;
}

/**
 * Sanitizes and rewrites one message body.
 *
 * DOMPurify already parses the HTML into a DOM, so the image/link rewrite runs
 * on the sanitized fragment directly: a second DOMParser round-trip would
 * build the whole document twice. Marketing emails are large and are parsed
 * again on every thread switch / image toggle, so this halves the transient
 * DOM (and the WebContent memory it peaks at).
 *
 * `inlineMap` resolves `cid:` images to the message's own attachments. They
 * are local files, so the remote-image switch neither hides nor counts them.
 */
function prepareHtml(
  html: string,
  showImages: boolean,
  inlineMap: Map<string, Attachment>,
): PreparedHtml {
  const fragment = DOMPurify.sanitize(html, {
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "input", "button", "link", "meta"],
    FORBID_ATTR: ["srcset", "ping"],
    ADD_ATTR: ["target"],
    RETURN_DOM_FRAGMENT: true,
  }) as unknown as DocumentFragment;
  let blocked = 0;
  fragment.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") ?? "";
    const contentId = contentIdFromSrc(src);
    if (contentId !== null) {
      const attachment = inlineMap.get(contentId);
      if (attachment) {
        img.setAttribute("src", api.attachmentUrl(attachment.id, { inline: true }));
      } else {
        // The part is missing: hide the image instead of leaving a broken icon.
        img.style.display = "none";
        img.setAttribute("alt", "");
      }
    } else if (/^https?:/i.test(src)) {
      if (!showImages) {
        img.setAttribute("data-blocked-src", src);
        img.removeAttribute("src");
        img.setAttribute("alt", "");
        // Avoid leaving an empty broken-image oval in the signature; the
        // banner above already explains that remote images are blocked.
        img.style.display = "none";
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
  fragment.querySelectorAll("a").forEach((anchor) => {
    anchor.setAttribute("target", "_blank");
    anchor.setAttribute("rel", "noreferrer noopener");
  });
  const holder = document.createElement("div");
  holder.appendChild(fragment);
  return { html: holder.innerHTML, blocked };
}

/**
 * Recently prepared bodies. Switching threads back and forth (j/k), toggling
 * images or translation all re-render the same message; caching the string
 * avoids re-sanitizing dozens of KB of HTML each time. Small LRU: prepared
 * bodies are ~tens of KB.
 */
const PREPARED_CACHE_LIMIT = 12;
const preparedCache = new Map<string, PreparedHtml>();

/** FNV-1a keeps the cache key small while still noticing edited drafts. */
function hashHtml(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function preparedHtmlFor(
  messageId: number,
  html: string,
  showImages: boolean,
  inlineMap: Map<string, Attachment>,
  inlineKey: string,
): PreparedHtml {
  // A draft's body changes when the user saves it; messageId alone would
  // keep serving the first prepared version from this cache. `inlineKey`
  // does the same for an attachment list that arrives with a later reload.
  const key = `${showImages ? 1 : 0}:${messageId}:${html.length}:${hashHtml(html)}:${inlineKey}`;
  const cached = preparedCache.get(key);
  if (cached) {
    preparedCache.delete(key);
    preparedCache.set(key, cached);
    return cached;
  }
  const prepared = prepareHtml(html, showImages, inlineMap);
  preparedCache.set(key, prepared);
  while (preparedCache.size > PREPARED_CACHE_LIMIT) {
    const oldest = preparedCache.keys().next().value;
    if (oldest === undefined) break;
    preparedCache.delete(oldest);
  }
  return prepared;
}

function selectedUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  const candidate = trimmed.replace(/[.,;:!?)\]}。，、；：！？]+$/, "");
  if (/^https?:\/\/[^\s]+$/i.test(candidate)) return candidate;
  if (/^www\.[^\s]+$/i.test(candidate)) return `https://${candidate}`;
  if (
    /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:\/[^\s]*)?$/i.test(candidate)
  ) {
    return `https://${candidate}`;
  }
  return null;
}

function emailLinkTarget(href: string): string | null {
  const trimmed = href.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (/^www\.[^\s]+$/i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

type TranslateStatus = "idle" | "working" | "done" | "partial" | "error";

function MessageBodyView({
  messageId,
  body,
  snippet,
  loadError,
  onRetry,
  initialShowImages,
  onEnableImages,
  attachments,
  translated,
  translateTarget,
  translationRevision,
  onTranslateStatus,
  onTranslateError,
}: {
  messageId: number;
  body: MessageBody | null;
  /** List preview shown while the full body is still on its way. */
  snippet?: string;
  loadError?: string;
  onRetry?: () => void;
  initialShowImages: boolean;
  onEnableImages: () => void;
  /** The message's own parts, for `cid:` images in the body. */
  attachments: Attachment[];
  translated: boolean;
  translateTarget: TranslateTarget;
  translationRevision: number;
  onTranslateStatus: (messageId: number, status: TranslateStatus) => void;
  onTranslateError: (message: string) => void;
}) {
  const [showImages, setShowImages] = useState(initialShowImages);

  useEffect(() => {
    if (initialShowImages) setShowImages(true);
  }, [initialShowImages]);

  const [selectionMenu, setSelectionMenu] = useState<{
    x: number;
    y: number;
    text: string;
    url: string | null;
  } | null>(null);

  useEffect(() => {
    if (!selectionMenu) return;
    const close = () => setSelectionMenu(null);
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
  }, [selectionMenu]);

  const onBodyClick = (event: ReactMouseEvent<HTMLElement>) => {
    const anchor = (event.target as Element | null)?.closest?.("a");
    if (!anchor) return;
    const target = emailLinkTarget(anchor.getAttribute("href") ?? "");
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    void api.openExternal(target);
  };

  const onBodyContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    const text = window.getSelection()?.toString().trim() ?? "";
    event.preventDefault();
    if (!text) {
      setSelectionMenu(null);
      return;
    }
    const url = selectedUrl(text);
    const width = 214;
    const height = url ? 94 : 64;
    setSelectionMenu({
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8)),
      text,
      url,
    });
  };

  const inlineMap = useMemo(() => buildInlineAttachmentMap(attachments), [attachments]);
  const inlineKey = useMemo(() => inlineAttachmentKey(inlineMap), [inlineMap]);

  const prepared = useMemo(
    () =>
      body?.html
        ? preparedHtmlFor(messageId, body.html, showImages, inlineMap, inlineKey)
        : null,
    [messageId, body?.html, showImages, inlineMap, inlineKey],
  );

  const [translation, setTranslation] = useState<{
    html?: string;
    text?: string;
    failed: boolean;
  } | null>(null);
  const [status, setStatus] = useState<TranslateStatus>("idle");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!body || !translated) {
      setTranslation(null);
      setStatus("idle");
      return;
    }

    let cancelled = false;
    setStatus("working");
    setTranslation(null);

    const run = async () => {
      try {
        if (prepared) {
          const result = await translateHtmlCached(prepared.html, translateTarget, {
            // Show each batch as soon as it lands; the rest stays original
            // until its turn, and the icon keeps pulsing meanwhile.
            onProgress: (partial) => {
              if (!cancelled) setTranslation({ html: partial, failed: false });
            },
          });
          if (cancelled) return;
          if (result.translated > 0) {
            setTranslation({ html: result.html, failed: result.failed });
          }
          setStatus(result.failed ? (result.translated > 0 ? "partial" : "error") : "done");
          if (result.failed) {
            onTranslateError(
              result.translated > 0
                ? "部分段落未能翻译，已保留原文"
                : "翻译失败，已显示原文",
            );
          }
        } else if (body.text) {
          const result = await translatePlainTextCached(body.text, translateTarget, {
            onProgress: (partial) => {
              if (!cancelled && partial !== body.text) {
                setTranslation({ text: partial, failed: false });
              }
            },
          });
          if (cancelled) return;
          if (!result.failed && result.text !== body.text) {
            setTranslation({ text: result.text, failed: false });
          }
          setStatus(result.failed ? "error" : "done");
          if (result.failed) onTranslateError("翻译失败，已显示原文");
        } else {
          setStatus("done");
        }
      } catch (error) {
        if (cancelled) return;
        setStatus("error");
        onTranslateError(
          `翻译失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [body, translated, translateTarget, translationRevision, prepared, attempt, onTranslateError]);

  useEffect(() => {
    onTranslateStatus(messageId, status);
  }, [messageId, onTranslateStatus, status]);

  useEffect(() => {
    return () => onTranslateStatus(messageId, "idle");
  }, [messageId, onTranslateStatus]);

  if (!body) {
    if (loadError) {
      return (
        <div className="body-error">
          <strong>正文加载失败</strong>
          <p>{loadError}</p>
          <button type="button" className="secondary" onClick={onRetry}>
            重试
          </button>
        </div>
      );
    }
    return (
      <div className="body-loading">
        <span className="spinner" /> 正在从服务器加载正文…
        {snippet ? <p className="body-loading-snippet">{snippet}</p> : null}
      </div>
    );
  }

  const shownHtml = translated && translation?.html ? translation.html : prepared?.html;
  const shownText = translated && translation?.text ? translation.text : body.text;
  const translationFailed = translated && (status === "error" || Boolean(translation?.failed));

  return (
    <div className="message-body">
      {translationFailed ? (
        <div className="translate-warning">
          <span>翻译未完成，已保留原文</span>
          <button className="link" onClick={() => setAttempt((value) => value + 1)}>
            重试
          </button>
        </div>
      ) : null}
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
      {prepared && shownHtml ? (
        <div
          className="mail-html"
          onClick={onBodyClick}
          onContextMenu={onBodyContextMenu}
          dangerouslySetInnerHTML={{ __html: shownHtml }}
        />
      ) : shownText ? (
        <pre className="mail-text" onContextMenu={onBodyContextMenu}>
          {shownText}
        </pre>
      ) : (
        <div className="body-empty">（无正文）</div>
      )}

      {selectionMenu &&
        createPortal(
          <div
            className="account-context-menu selection-context-menu"
            style={{ left: selectionMenu.x, top: selectionMenu.y }}
            onMouseDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
          >
            {selectionMenu.url && (
              <button
                className="context-menu-item"
                onClick={() => {
                  const url = selectionMenu.url;
                  setSelectionMenu(null);
                  if (url) void api.openExternal(url);
                }}
              >
                <ExternalLinkIcon size={15} />
                用默认浏览器打开
              </button>
            )}
            <button
              className="context-menu-item"
              onClick={() => {
                const text = selectionMenu.text;
                setSelectionMenu(null);
                void copyText(text);
              }}
            >
              <CopyIcon size={15} />
              复制
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}

function MessageCard({
  message,
  body,
  loading,
  bodyError,
  onLoadBody,
  onRetryBody,
  onToggleStar,
  onToggleUnread,
  onDelete,
  onReply,
  onReplyAll,
  onForward,
  onEnableImages,
  translated,
  translateTarget,
  translationRevision,
  onTranslateStatus,
  onTranslateError,
  isLast,
  isFirst,
  draftMode,
  redFlagMode,
}: {
  message: MessageDetail;
  body: MessageBody | undefined;
  loading: boolean;
  bodyError?: string;
  onLoadBody: (messageId: number) => void;
  onRetryBody: (messageId: number) => void;
  onToggleStar: (message: MessageDetail) => void;
  onToggleUnread: (message: MessageDetail) => void;
  onDelete: (message: MessageDetail) => void;
  onReply: (message: MessageDetail) => void;
  onReplyAll: (message: MessageDetail) => void;
  onForward: (message: MessageDetail) => void;
  onEnableImages: (message: MessageDetail) => void;
  translated: boolean;
  translateTarget: TranslateTarget;
  translationRevision: number;
  onTranslateStatus: (messageId: number, status: TranslateStatus) => void;
  onTranslateError: (message: string) => void;
  isLast: boolean;
  isFirst: boolean;
  draftMode: boolean;
  redFlagMode: boolean;
}) {
  const [expanded, setExpanded] = useState(isLast || isFirst);

  useEffect(() => {
    if (expanded && !body && !loading && !bodyError) onLoadBody(message.id);
  }, [expanded, body, bodyError, loading, message.id, onLoadBody]);

  return (
    <article className={`message-card ${message.isUnread ? "unread" : ""}`}>
      <header className="message-head">
        <Avatar person={message.from} size={36} />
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
          <div className="message-side-top">
            <time title={message.dateSent || message.dateReceived}>
              {fullDate(message.dateSent || message.dateReceived)}
            </time>
            {message.isAnswered && (
              <span className="message-answered" title="已回复">
                已回复
              </span>
            )}
          </div>
          {!draftMode && (
            <div className="message-actions">
              <button
                className={`icon-button small ${message.isStarred ? "active" : ""} ${
                  redFlagMode ? "flag-toggle" : ""
                }`}
                title={
                  redFlagMode
                    ? message.isStarred
                      ? "取消红旗"
                      : "设为红旗"
                    : message.isStarred
                      ? "取消星标"
                      : "加星标"
                }
                aria-label={
                  redFlagMode
                    ? message.isStarred
                      ? "取消红旗"
                      : "设为红旗"
                    : undefined
                }
                onClick={() => onToggleStar(message)}
              >
                {redFlagMode ? (
                  <img
                    className="red-flag-icon"
                    src={redFlag}
                    width={14}
                    height={15}
                    alt=""
                    draggable={false}
                  />
                ) : (
                  <StarIcon size={15} filled={message.isStarred} />
                )}
              </button>
              <button
                className="icon-button small"
                title={message.isUnread ? "标为已读" : "标为未读"}
                onClick={() => onToggleUnread(message)}
              >
                <span className={`unread-toggle ${message.isUnread ? "is-unread" : ""}`} />
              </button>
              {!message.isDraft && (
                <>
                  <button
                    className="icon-button small"
                    title="回复"
                    aria-label="回复"
                    onClick={() => onReply(message)}
                  >
                    <ReplyIcon size={15} />
                  </button>
                  <button
                    className="icon-button small"
                    title="全部回复"
                    aria-label="全部回复"
                    onClick={() => onReplyAll(message)}
                  >
                    <ReplyAllIcon size={15} />
                  </button>
                  <button
                    className="icon-button small"
                    title="转发"
                    aria-label="转发"
                    onClick={() => onForward(message)}
                  >
                    <ForwardIcon size={15} />
                  </button>
                </>
              )}
              <button
                className="icon-button small danger"
                title="删除"
                onClick={() => onDelete(message)}
              >
                <TrashIcon size={15} />
              </button>
            </div>
          )}
        </div>
      </header>

      {expanded || body ? (
        <MessageBodyView
          messageId={message.id}
          body={body ?? null}
          snippet={message.snippet}
          loadError={bodyError}
          onRetry={() => onRetryBody(message.id)}
          initialShowImages={message.showImages}
          onEnableImages={() => onEnableImages(message)}
          attachments={message.attachments}
          translated={translated}
          translateTarget={translateTarget}
          translationRevision={translationRevision}
          onTranslateStatus={onTranslateStatus}
          onTranslateError={onTranslateError}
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
  bodyErrors,
  onLoadBody,
  onRetryBody,
  onToggleStar,
  onToggleUnread,
  onDelete,
  onReply,
  onReplyAll,
  onForward,
  onWriteDraft,
  writingDraft,
  draftMode,
  spamMode,
  showRestore,
  onArchive,
  onMoveTo,
  onSpam,
  onRestoreInbox,
  mailboxes,
  onEnableImages,
  translated,
  translateOffered,
  translateTarget,
  onToggleTranslate,
  onTranslateError,
  translationRevision,
}: ReaderProps) {
  const thread = detail?.thread ?? null;
  const [translatedSubject, setTranslatedSubject] = useState<string | null>(null);
  const [subjectStatus, setSubjectStatus] = useState<TranslateStatus>("idle");
  const [bodyStatus, setBodyStatus] = useState<Record<number, TranslateStatus>>({});
  const [moveMenu, setMoveMenu] = useState<{ x: number; y: number } | null>(null);
  const moveButtonRef = useRef<HTMLButtonElement | null>(null);

  // "移动到…" offers the folders of the thread's own account, minus the ones
  // its messages already sit in.
  const moveGroups = useMemo<MoveFolderGroup[]>(() => {
    if (!detail) return [];
    const current = new Set(detail.messages.map((message) => message.mailboxPath));
    return [
      {
        accountId: detail.thread.accountId,
        label: "",
        folders: moveFolderOptions(mailboxes, detail.thread.accountId, current),
      },
    ];
  }, [detail, mailboxes]);

  useEffect(() => {
    setBodyStatus({});
  }, [thread?.id]);

  useEffect(() => {
    setMoveMenu(null);
  }, [thread?.id]);

  const openMoveMenu = () => {
    const rect = moveButtonRef.current?.getBoundingClientRect();
    setMoveMenu({ x: rect ? rect.right - 216 : 8, y: rect ? rect.bottom + 6 : 8 });
  };

  useEffect(() => {
    if (!translated || !thread?.subject) {
      setTranslatedSubject(null);
      setSubjectStatus("idle");
      return;
    }
    if (!needsTranslation(thread.subject, translateTarget, 1)) {
      setTranslatedSubject(null);
      setSubjectStatus("done");
      return;
    }

    let cancelled = false;
    setTranslatedSubject(null);
    setSubjectStatus("working");
    void translateTextCached(thread.subject, translateTarget)
      .then((value) => {
        if (cancelled) return;
        setTranslatedSubject(value);
        setSubjectStatus("done");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setSubjectStatus("error");
        onTranslateError(
          `主题翻译失败：${error instanceof Error ? error.message : String(error)}`,
        );
      });
    return () => {
      cancelled = true;
    };
  }, [
    translated,
    translateTarget,
    translationRevision,
    thread?.id,
    thread?.subject,
    onTranslateError,
  ]);

  const handleBodyStatus = useCallback(
    (messageId: number, status: TranslateStatus) => {
      setBodyStatus((previous) =>
        previous[messageId] === status ? previous : { ...previous, [messageId]: status },
      );
    },
    [],
  );

  const busy =
    translated &&
    (subjectStatus === "working" ||
      Object.values(bodyStatus).some((status) => status === "working"));
  const failed =
    translated &&
    (subjectStatus === "error" ||
      Object.values(bodyStatus).some((status) => status === "error"));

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

  const activeThread = detail.thread;
  const { messages } = detail;
  const last = messages[messages.length - 1];
  // A thread in the Drafts folder is edited/deleted as a draft, even when it
  // also contains earlier copies or a sent message.
  const draftMessage =
    [...messages].reverse().find((message) => message.isDraft) ?? last;
  // 163 exposes IMAP \Flagged as “红旗邮件”. Keep Gmail/QQ on the star model.
  const redFlagMode = activeThread.accountProvider === "163";
  const threadFlagged = messages.some((message) => message.isStarred);
  const flagTarget = messages.find((message) => message.isStarred) ?? last;
  const subject = translated && translatedSubject ? translatedSubject : activeThread.subject;

  return (
    <section className="reader">
      <header className="reader-header" data-tauri-drag-region="deep">
        <div className="reader-title">
          <h1
            className={redFlagMode && threadFlagged ? "is-red-flag" : undefined}
            title={translated && translatedSubject ? activeThread.subject : undefined}
          >
            {subject}
          </h1>
          <div className="reader-sub">
            <span className="account-pill" style={{ background: activeThread.accountColor }}>
              {activeThread.accountEmail}
            </span>
            <span>{messages.length} 封邮件</span>
          </div>
        </div>
        <div className="reader-actions">
          {draftMode ? (
            <>
              <button
                className="secondary"
                onClick={() => draftMessage && onWriteDraft(draftMessage)}
                disabled={!draftMessage || writingDraft}
              >
                <EditIcon size={15} /> {writingDraft ? "正在打开…" : "写邮件"}
              </button>
              <button
                className="icon-button danger"
                title="删除草稿"
                aria-label="删除草稿"
                onClick={() => draftMessage && onDelete(draftMessage)}
                disabled={!draftMessage}
              >
                <TrashIcon size={17} />
              </button>
            </>
          ) : (
            <>
              {translateOffered || translated ? (
                <div className="translate-control">
                  <button
                    className={`icon-button translate-button ${translated ? "active" : ""} ${
                      busy ? "is-working" : ""
                    } ${failed ? "has-error" : ""}`}
                    aria-label={translated ? "显示原文" : `翻译为${targetLabel(translateTarget)}`}
                    aria-pressed={translated}
                    onClick={onToggleTranslate}
                  >
                    <TranslateIcon size={17} />
                  </button>
                  <span className="translate-hint" role="tooltip">
                    <span>{translated ? "显示原文" : `翻译为${targetLabel(translateTarget)}`}</span>
                    <kbd>T</kbd>
                  </span>
                </div>
              ) : null}
              <button
                className="secondary"
                onClick={() => last && onReply(last)}
                disabled={!last}
                title="回复"
                aria-label="回复"
              >
                <ReplyIcon size={15} /> <span className="action-label">回复</span>
              </button>
              <button
                className={`icon-button ${threadFlagged ? "active" : ""} ${
                  redFlagMode ? "flag-toggle" : ""
                }`}
                title={
                  redFlagMode
                    ? threadFlagged
                      ? "取消红旗"
                      : "设为红旗"
                    : threadFlagged
                      ? "取消星标"
                      : "加星标"
                }
                aria-label={
                  redFlagMode
                    ? threadFlagged
                      ? "取消红旗"
                      : "设为红旗"
                    : undefined
                }
                onClick={() => flagTarget && onToggleStar(flagTarget)}
                disabled={!flagTarget}
              >
                {redFlagMode ? (
                  <img
                    className="red-flag-icon"
                    src={redFlag}
                    width={17}
                    height={18}
                    alt=""
                    draggable={false}
                  />
                ) : (
                  <StarIcon size={17} filled={threadFlagged} />
                )}
              </button>
              <span className="reader-actions-separator" aria-hidden="true" />
              <button
                className="icon-button"
                title="归档"
                aria-label="归档"
                onClick={onArchive}
              >
                <ArchiveIcon size={17} />
              </button>
              <button
                ref={moveButtonRef}
                className={`icon-button ${moveMenu ? "is-open" : ""}`}
                title="移动到…"
                aria-label="移动到…"
                aria-haspopup="menu"
                aria-expanded={Boolean(moveMenu)}
                onClick={() => (moveMenu ? setMoveMenu(null) : openMoveMenu())}
              >
                <FolderIcon size={17} />
              </button>
              <button
                className="icon-button"
                title={spamMode ? "这不是垃圾" : "标记为垃圾"}
                aria-label={spamMode ? "这不是垃圾" : "标记为垃圾"}
                onClick={onSpam}
              >
                {spamMode ? <InboxIcon size={17} /> : <SpamIcon size={17} />}
              </button>
              {showRestore ? (
                <button
                  className="icon-button"
                  title="恢复到收件箱"
                  aria-label="恢复到收件箱"
                  onClick={onRestoreInbox}
                >
                  <InboxIcon size={17} />
                </button>
              ) : null}
            </>
          )}
        </div>
      </header>

      {moveMenu ? (
        <MoveMenu
          groups={moveGroups}
          x={moveMenu.x}
          y={moveMenu.y}
          onPick={(_accountId, path) => onMoveTo(path)}
          onClose={() => setMoveMenu(null)}
        />
      ) : null}

      <div className="reader-scroll">
        {messages.map((message, index) => (
          <MessageCard
            key={message.id}
            message={message}
            body={bodies[message.id]}
            loading={Boolean(bodyLoading[message.id])}
            bodyError={bodyErrors[message.id]}
            onLoadBody={onLoadBody}
            onRetryBody={onRetryBody}
            onToggleStar={onToggleStar}
            onToggleUnread={onToggleUnread}
            onDelete={onDelete}
            onReply={onReply}
            onReplyAll={onReplyAll}
            onForward={onForward}
            onEnableImages={onEnableImages}
            translated={translated}
            translateTarget={translateTarget}
            translationRevision={translationRevision}
            onTranslateStatus={handleBodyStatus}
            onTranslateError={onTranslateError}
            isLast={index === messages.length - 1}
            isFirst={index === 0}
            draftMode={draftMode}
            redFlagMode={redFlagMode}
          />
        ))}
      </div>
    </section>
  );
}