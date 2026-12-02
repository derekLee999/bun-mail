import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { join, resolve } from "node:path";
import type {
  Account,
  CreateAccountInput,
  Draft,
  Mailbox,
  MessageDetail,
  OutgoingAttachment,
  ProviderId,
  SendMessageInput,
  ThreadDetail,
  ThreadSummary,
} from "../shared/types.ts";
import { APP_NAME, APP_VERSION, ATTACHMENTS_DIR, HOST, PORT, WEB_DIST } from "./config.ts";
import {
  deleteAccountRow,
  deleteDraft,
  getAccountRow,
  getAttachment,
  getDraft,
  getMessageBody,
  getMessageRow,
  getThreadRow,
  insertAccount,
  listAccountRows,
  listAttachments,
  listDrafts,
  listMailboxRows,
  listMessagesByThread,
  listThreadRows,
  mailboxCounts,
  saveDraft as saveDraftRow,
  setMessageShowImages,
  updateAccountAvatar,
  updateAccountDisplayName,
  type AccountRow,
  type DraftRow,
  type MessageRow,
  type ThreadWithAccount,
} from "./db/repo.ts";
import { deletePassword, getPassword, savePassword } from "./auth/keychain.ts";
import { AccountManager, testImapConnection, type FlagPatch } from "./imap/manager.ts";
import { providerPreset } from "./imap/providers.ts";
import { buildMessage, parseRecipientList } from "./smtp/mime.ts";
import { sendSmtp, SmtpError } from "./smtp/client.ts";
import { avatarColor, errorMessage, log } from "./util.ts";
import { closeDb, initDb } from "./db/index.ts";

const CORS_ORIGINS = new Set([
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
]);

const encoder = new TextEncoder();

// A 160px square JPEG stays far below this; the cap keeps a malformed or
// oversized data URL out of SQLite while still allowing high-DPI avatars.
const MAX_ACCOUNT_AVATAR_CHARS = 400_000;
const ACCOUNT_AVATAR_PATTERN = /^data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

interface SseClient {
  controller: ReadableStreamDefaultController<Uint8Array>;
  keepAlive: ReturnType<typeof setInterval>;
}

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("origin");
  if (!origin || !CORS_ORIGINS.has(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...extra },
  });
}

function fail(message: string, status = 400, extra: Record<string, string> = {}): Response {
  return json({ error: message }, status, extra);
}

export interface ServerHandle {
  server: ReturnType<typeof Bun.serve>;
  broadcast: (event: Record<string, unknown>) => void;
  stop: () => void;
}

export function startServer(manager: AccountManager): ServerHandle {
  const clients = new Set<SseClient>();

  function broadcast(event: Record<string, unknown>) {
    const payload = encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
    for (const client of clients) {
      try {
        client.controller.enqueue(payload);
      } catch {
        clearInterval(client.keepAlive);
        clients.delete(client);
      }
    }
  }

  function accountView(row: AccountRow): Account {
    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name || row.email.split("@")[0],
      provider: row.provider as ProviderId,
      color: row.color,
      avatar: row.avatar || undefined,
      sortOrder: row.sort_order,
      disabled: Boolean(row.disabled),
      createdAt: row.created_at,
      status: manager.status(row.id),
    };
  }

  function threadView(row: ThreadWithAccount): ThreadSummary {
    let participants: ThreadSummary["participants"] = [];
    try {
      participants = JSON.parse(row.participants);
    } catch {
      participants = [];
    }
    const accountEmail = row.account_email.toLowerCase();
    const visibleParticipants = participants.filter(
      (person) => person.address.toLowerCase() !== accountEmail,
    );
    return {
      id: row.id,
      accountId: row.account_id,
      accountEmail: row.account_email,
      accountColor: row.account_color,
      subject: row.subject || "(无主题)",
      snippet: row.snippet,
      participants: visibleParticipants.length ? visibleParticipants : participants,
      lastDate: row.last_date,
      messageCount: row.message_count,
      hasUnread: Boolean(row.has_unread),
      hasStarred: Boolean(row.has_starred),
      hasAttachment: Boolean(row.has_attachment),
      inInbox: Boolean(row.in_inbox),
      hasSent: Boolean(row.has_sent),
      hasDraft: Boolean(row.has_draft),
      isTrash: Boolean(row.is_trash),
      isSpam: Boolean(row.is_spam),
      latestMessageId: row.latest_message_id ?? null,
    };
  }

  function messageView(row: MessageRow): MessageDetail {
    const to = safeJson(row.to_json);
    const cc = safeJson(row.cc_json);
    return {
      id: row.id,
      threadId: row.thread_id,
      accountId: row.account_id,
      mailboxPath: row.mailbox_path,
      uid: row.uid,
      uidValidity: row.uid_validity,
      messageId: row.message_id,
      inReplyTo: row.in_reply_to,
      references: safeStringArray(row.references_json),
      subject: row.subject,
      from: {
        name: row.from_name ?? undefined,
        address: row.from_address ?? "unknown",
      },
      to,
      cc,
      dateSent: row.date_sent,
      dateReceived: row.date_received,
      snippet: row.snippet,
      size: row.size,
      hasAttachment: Boolean(row.has_attachment),
      isUnread: Boolean(row.is_unread),
      isStarred: Boolean(row.is_starred),
      isDraft: Boolean(row.is_draft),
      bodyState: row.body_state,
      showImages: Boolean(row.show_images),
      body: null,
      attachments: listAttachments(row.id).map((att) => ({
        id: att.id,
        messageId: att.message_id,
        filename: att.filename,
        mimeType: att.mime_type,
        size: att.size,
        contentId: att.content_id ?? undefined,
        isInline: Boolean(att.is_inline),
      })),
    };
  }

  async function handler(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();
    const cors = corsHeaders(request);

    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      // The API is bound to loopback, but a random web page can still issue
      // "simple" cross-origin POSTs. Reject foreign origins and require a JSON
      // content type for mutating calls (the app's own requests always use it).
      if (method === "POST" || method === "PATCH" || method === "DELETE") {
        const origin = request.headers.get("origin");
        if (origin && !CORS_ORIGINS.has(origin)) {
          return fail("forbidden origin", 403, cors);
        }
        if (method !== "DELETE") {
          const length = request.headers.get("content-length") ?? "0";
          const hasBody =
            (length !== "0" && length !== "") ||
            Boolean(request.headers.get("transfer-encoding"));
          const type = (request.headers.get("content-type") ?? "").toLowerCase();
          if (hasBody && !type.startsWith("application/json")) {
            return fail("content-type must be application/json", 415, cors);
          }
        }
      }

      if (pathname === "/api/health") {
        return json({ ok: true, name: APP_NAME, version: APP_VERSION }, 200, cors);
      }

      if (pathname === "/api/events" && method === "GET") {
        return sseResponse(request, clients, cors);
      }

      if (!pathname.startsWith("/api/")) {
        const staticResponse = serveStatic(pathname);
        if (staticResponse) return staticResponse;
        return fail("not found", 404, cors);
      }

      // ---------------------------------------------------------- accounts
      if (pathname === "/api/accounts" && method === "GET") {
        const rows = listAccountRows();
        return json(rows.map(accountView), 200, cors);
      }

      if (pathname === "/api/accounts" && method === "POST") {
        const body = (await request.json()) as CreateAccountInput;
        const email = (body.email ?? "").trim().toLowerCase();
        const password = body.password ?? "";
        const provider = body.provider as ProviderId;
        if (!email.includes("@")) return fail("请输入有效邮箱地址", 400, cors);
        if (!password) return fail("请输入密码或授权码", 400, cors);
        if (listAccountRows().some((account) => account.email === email)) {
          return fail("这个邮箱已经添加过了", 409, cors);
        }
        if (!["gmail", "qq", "163"].includes(provider)) {
          return fail("暂不支持该邮箱服务商", 400, cors);
        }

        const avatar = typeof body.avatar === "string" ? body.avatar.trim() : "";
        if (
          avatar &&
          (avatar.length > MAX_ACCOUNT_AVATAR_CHARS || !ACCOUNT_AVATAR_PATTERN.test(avatar))
        ) {
          return fail("头像格式无效，请重新选择图片", 400, cors);
        }

        await testImapConnection({ email, password, provider });

        const id = crypto.randomUUID();
        const row: AccountRow = {
          id,
          email,
          display_name: (body.displayName ?? "").trim() || email.split("@")[0],
          provider,
          color: avatarColor(email),
          avatar,
          sort_order: listAccountRows().length,
          disabled: 0,
          created_at: new Date().toISOString(),
        };
        insertAccount({
          id: row.id,
          email: row.email,
          display_name: row.display_name,
          provider: row.provider,
          color: row.color,
          avatar: row.avatar,
          sort_order: row.sort_order,
          created_at: row.created_at,
        });

        try {
          await savePassword(email, password);
        } catch (error) {
          deleteAccountRow(id);
          throw error;
        }

        manager.start(row);
        return json(accountView(row), 201, cors);
      }

      const accountMatch = pathname.match(/^\/api\/accounts\/([^/]+)$/);
      if (accountMatch && method === "DELETE") {
        const id = accountMatch[1];
        const row = getAccountRow(id);
        if (!row) return fail("账号不存在", 404, cors);
        manager.stop(id);
        await deletePassword(row.email).catch(() => {});
        deleteAccountRow(id);
        rmSync(join(ATTACHMENTS_DIR, id), { recursive: true, force: true });
        return json({ ok: true }, 200, cors);
      }

      const reconnectMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/reconnect$/);
      if (reconnectMatch && method === "POST") {
        const id = reconnectMatch[1];
        const row = getAccountRow(id);
        if (!row) return fail("账号不存在", 404, cors);
        manager.start(row);
        return json({ ok: true }, 200, cors);
      }

      const passwordMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/password$/);
      if (passwordMatch && method === "POST") {
        const id = passwordMatch[1];
        const row = getAccountRow(id);
        if (!row) return fail("账号不存在", 404, cors);
        const body = (await request.json()) as { password?: string };
        const password = body.password ?? "";
        if (!password) return fail("请输入密码或授权码", 400, cors);
        await testImapConnection({
          email: row.email,
          password,
          provider: row.provider as ProviderId,
        });
        await savePassword(row.email, password);
        manager.start(row);
        return json({ ok: true }, 200, cors);
      }

      const nameMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/name$/);
      if (nameMatch && method === "POST") {
        const id = nameMatch[1];
        const row = getAccountRow(id);
        if (!row) return fail("账号不存在", 404, cors);
        const body = (await request.json()) as { displayName?: string };
        const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
        if (!displayName) return fail("名称不能为空", 400, cors);
        if (displayName.length > 60) return fail("名称不能超过 60 个字符", 400, cors);
        updateAccountDisplayName(id, displayName);
        return json(accountView({ ...row, display_name: displayName }), 200, cors);
      }

      const avatarMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/avatar$/);
      if (avatarMatch && method === "POST") {
        const id = avatarMatch[1];
        const row = getAccountRow(id);
        if (!row) return fail("账号不存在", 404, cors);
        const body = (await request.json()) as { avatar?: string };
        const avatar = typeof body.avatar === "string" ? body.avatar.trim() : "";
        if (
          avatar &&
          (avatar.length > MAX_ACCOUNT_AVATAR_CHARS || !ACCOUNT_AVATAR_PATTERN.test(avatar))
        ) {
          return fail("头像格式无效，请重新选择图片", 400, cors);
        }
        updateAccountAvatar(id, avatar);
        return json(accountView({ ...row, avatar }), 200, cors);
      }

      // --------------------------------------------------------- mailboxes
      if (pathname === "/api/mailboxes" && method === "GET") {
        const accountId = url.searchParams.get("account") ?? undefined;
        const rows = listMailboxRows(accountId);
        const counts = new Map(
          mailboxCounts().map((item) => [`${item.accountId}:${item.path}`, item]),
        );
        const boxes: Mailbox[] = rows.map((row) => {
          const count = counts.get(`${row.account_id}:${row.path}`);
          return {
            accountId: row.account_id,
            path: row.path,
            name: row.name,
            role: row.role,
            delimiter: row.delimiter,
            specialUse: row.special_use ?? undefined,
            subscribed: Boolean(row.subscribed),
            unread: count?.unread ?? 0,
            total: count?.total ?? 0,
          };
        });
        return json(boxes, 200, cors);
      }

      // ----------------------------------------------------------- threads
      if (pathname === "/api/threads" && method === "GET") {
        const accountId = url.searchParams.get("account") ?? undefined;
        const mailboxPath = url.searchParams.get("mailbox") ?? undefined;
        const viewParam = url.searchParams.get("view") ?? undefined;
        const q = url.searchParams.get("q") ?? undefined;
        const unreadOnly = url.searchParams.get("unread") === "1";
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 50)));
        const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0));

        let view: "unified" | "account" | "mailbox" | "sent" | "search" = "unified";
        if (q) view = "search";
        else if (mailboxPath) view = "mailbox";
        else if (viewParam === "sent") view = "sent";
        else if (accountId) view = "account";

        const { rows, total } = listThreadRows({
          view,
          accountId,
          mailboxPath,
          q,
          unreadOnly,
          limit,
          offset,
        });
        return json({ threads: rows.map(threadView), total }, 200, cors);
      }

      const threadMatch = pathname.match(/^\/api\/threads\/(\d+)$/);
      if (threadMatch && method === "GET") {
        const threadId = Number(threadMatch[1]);
        const thread = getThreadRow(threadId);
        if (!thread) return fail("会话不存在", 404, cors);
        const messages = listMessagesByThread(threadId).map(messageView);
        const detail: ThreadDetail = { thread: threadView(thread), messages };
        return json(detail, 200, cors);
      }

      // --------------------------------------------------------- open browser
      if (pathname === "/api/open-external" && method === "POST") {
        const body = (await request.json()) as { url?: unknown };
        const raw = typeof body.url === "string" ? body.url : "";
        let target: URL;
        try {
          target = new URL(raw);
        } catch {
          return fail("无效链接", 400, cors);
        }
        if (raw.length > 4096 || !/^https?:$/.test(target.protocol)) {
          return fail("仅支持 http/https 链接", 400, cors);
        }
        try {
          Bun.spawn(["open", target.toString()], {
            stdout: "ignore",
            stderr: "ignore",
          });
          return json({ ok: true }, 200, cors);
        } catch (error) {
          return fail(`无法打开链接：${errorMessage(error)}`, 500, cors);
        }
      }

      // ------------------------------------------------------------ avatars
      if (pathname === "/api/avatar" && method === "GET") {
        const domain = normalizeDomain(url.searchParams.get("domain") ?? "");
        if (!domain) return fail("无效域名", 400, cors);
        const avatar = await loadAvatar(domain);
        if (!avatar) {
          return new Response(null, {
            status: 404,
            headers: { ...cors, "cache-control": "no-store" },
          });
        }
        return new Response(avatar.data, {
          headers: {
            ...cors,
            "content-type": avatar.type,
            "cache-control": "public, max-age=86400",
          },
        });
      }

      // ------------------------------------------------------------ images
      if (pathname === "/api/image" && method === "GET") {
        const rawUrl = url.searchParams.get("url") ?? "";
        if (!rawUrl || rawUrl.length > 4096) {
          return fail("缺少图片地址", 400, cors);
        }
        try {
          const image = await loadRemoteImage(rawUrl);
          return new Response(image.data, {
            headers: {
              ...cors,
              "content-type": image.type,
              "cache-control": "private, max-age=86400",
            },
          });
        } catch (error) {
          log("api", `image proxy failed: ${errorMessage(error)}`);
          return fail("图片加载失败", 502, cors);
        }
      }

      // ---------------------------------------------------------- previews
      if (pathname === "/api/previews" && method === "POST") {
        const body = (await request.json()) as { threadIds?: number[] };
        const requested = Array.isArray(body.threadIds) ? body.threadIds : [];
        const ids = [...new Set(requested.filter((id) => Number.isFinite(id)))].slice(0, 80);
        const updates: Record<number, string> = {};
        const byAccount = new Map<
          string,
          Array<{ threadId: number; messageId: number }>
        >();

        for (const threadId of ids) {
          const thread = getThreadRow(threadId);
          if (!thread) continue;
          const messages = listMessagesByThread(threadId);
          const latestWithoutPreview = [...messages]
            .reverse()
            .find((message) => !message.snippet);
          if (!latestWithoutPreview) continue;
          const items = byAccount.get(thread.account_id) ?? [];
          items.push({ threadId, messageId: latestWithoutPreview.id });
          byAccount.set(thread.account_id, items);
        }

        for (const [accountId, items] of byAccount) {
          try {
            const results = await manager.fillPreviews(
              accountId,
              items.map((item) => item.messageId),
            );
            const threadByMessage = new Map(
              items.map((item) => [item.messageId, item.threadId]),
            );
            for (const result of results) {
              const threadId = threadByMessage.get(result.messageId);
              if (threadId) updates[threadId] = result.snippet;
            }
          } catch (error) {
            log("api", `preview fetch failed: ${errorMessage(error)}`);
          }
        }

        return json({ updates }, 200, cors);
      }

      // ---------------------------------------------------------- messages
      const bodyMatch = pathname.match(/^\/api\/messages\/(\d+)\/body$/);
      if (bodyMatch && method === "POST") {
        const messageId = Number(bodyMatch[1]);
        const row = getMessageRow(messageId);
        if (!row) return fail("邮件不存在", 404, cors);
        const cached = getMessageBody(messageId);
        if (cached) return json(cached, 200, cors);
        const body = await manager.loadBody(row.account_id, messageId);
        return json(body, 200, cors);
      }

      const flagsMatch = pathname.match(/^\/api\/messages\/(\d+)\/flags$/);
      if (flagsMatch && method === "POST") {
        const messageId = Number(flagsMatch[1]);
        const row = getMessageRow(messageId);
        if (!row) return fail("邮件不存在", 404, cors);
        const patch = (await request.json()) as FlagPatch;
        await manager.setFlags(row.account_id, messageId, patch);
        return json({ ok: true }, 200, cors);
      }

      const imagesMatch = pathname.match(/^\/api\/messages\/(\d+)\/images$/);
      if (imagesMatch && method === "POST") {
        const messageId = Number(imagesMatch[1]);
        const row = getMessageRow(messageId);
        if (!row) return fail("邮件不存在", 404, cors);
        const body = (await request.json()) as { show?: boolean };
        setMessageShowImages(messageId, Boolean(body.show));
        return json({ ok: true }, 200, cors);
      }

      const deleteMatch = pathname.match(/^\/api\/messages\/(\d+)\/delete$/);
      if (deleteMatch && method === "POST") {
        const messageId = Number(deleteMatch[1]);
        const row = getMessageRow(messageId);
        if (!row) return fail("邮件不存在", 404, cors);
        await manager.deleteMessage(row.account_id, messageId);
        return json({ ok: true }, 200, cors);
      }

      // ------------------------------------------------------- attachments
      const attachmentMatch = pathname.match(/^\/api\/attachments\/(\d+)$/);
      if (attachmentMatch && method === "GET") {
        const attachment = getAttachment(Number(attachmentMatch[1]));
        if (!attachment || !attachment.local_path || !existsSync(attachment.local_path)) {
          return fail("附件不存在", 404, cors);
        }
        const file = Bun.file(attachment.local_path);
        return new Response(file, {
          headers: {
            ...cors,
            "content-type": attachment.mime_type || "application/octet-stream",
            "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(attachment.filename)}`,
          },
        });
      }

      // ------------------------------------------------------------ drafts
      if (pathname === "/api/drafts" && method === "GET") {
        return json(listDrafts().map((row) => draftView(row, false)), 200, cors);
      }

      if (pathname === "/api/drafts" && method === "POST") {
        const body = (await request.json()) as Record<string, unknown>;
        const id =
          typeof body.id === "string" && body.id.trim()
            ? body.id.trim().slice(0, 200)
            : crypto.randomUUID();
        // Autosave omits `attachments` when the files did not change, so keep
        // the previously stored bytes instead of wiping them on every keypress.
        let attachments: OutgoingAttachment[];
        try {
          if (Object.prototype.hasOwnProperty.call(body, "attachments")) {
            attachments = normalizeOutgoingAttachments(body.attachments);
          } else {
            const existing = getDraft(id);
            attachments = existing ? storedAttachments(existing.attachments_json) : [];
          }
        } catch (error) {
          return fail(errorMessage(error), 400, cors);
        }
        const html = typeof body.html === "string" ? body.html.slice(0, 30 * 1024 * 1024) : "";
        const text =
          typeof body.text === "string"
            ? body.text.slice(0, 5 * 1024 * 1024)
            : typeof body.body === "string"
              ? body.body.slice(0, 5 * 1024 * 1024)
              : "";
        saveDraftRow({
          id,
          accountId: typeof body.accountId === "string" ? body.accountId : null,
          to: stringList(body.to).slice(0, 100),
          cc: stringList(body.cc).slice(0, 100),
          bcc: stringList(body.bcc).slice(0, 100),
          subject: typeof body.subject === "string" ? body.subject.slice(0, 4000) : "",
          text,
          html,
          attachments,
          inReplyTo:
            typeof body.inReplyTo === "string" ? body.inReplyTo.slice(0, 2000) : null,
          references: stringList(body.references).slice(0, 200),
        });
        return json({ ok: true, id }, 200, cors);
      }

      const draftMatch = pathname.match(/^\/api\/drafts\/([^/]+)$/);
      if (draftMatch && method === "GET") {
        const row = getDraft(decodeURIComponent(draftMatch[1]));
        if (!row) return fail("草稿不存在", 404, cors);
        return json(draftView(row, true), 200, cors);
      }
      if (draftMatch && method === "DELETE") {
        deleteDraft(decodeURIComponent(draftMatch[1]));
        return json({ ok: true }, 200, cors);
      }

      // -------------------------------------------------------------- send
      if (pathname === "/api/send" && method === "POST") {
        const body = (await request.json()) as SendMessageInput;
        const accountId = typeof body.accountId === "string" ? body.accountId : "";
        const account = getAccountRow(accountId);
        if (!account) return fail("账号不存在", 404, cors);

        const to = parseRecipientList(body.to as unknown as string | string[]);
        const cc = parseRecipientList(body.cc as unknown as string | string[]);
        const bcc = parseRecipientList(body.bcc as unknown as string | string[]);
        const invalid = [...to.invalid, ...cc.invalid, ...bcc.invalid];
        if (invalid.length) {
          return fail(`收件地址无效：${invalid.slice(0, 3).join("、")}`, 400, cors);
        }
        if (!to.valid.length && !cc.valid.length && !bcc.valid.length) {
          return fail("请至少填写一个收件人", 400, cors);
        }

        let attachments: OutgoingAttachment[];
        try {
          attachments = normalizeOutgoingAttachments(body.attachments);
        } catch (error) {
          return fail(errorMessage(error), 400, cors);
        }

        const html = typeof body.html === "string" ? body.html : "";
        const text = typeof body.text === "string" ? body.text : "";
        if (Buffer.byteLength(html, "utf8") > 30 * 1024 * 1024) {
          return fail("正文过大", 413, cors);
        }

        const subject = typeof body.subject === "string" ? body.subject : "";
        const references = stringList(body.references).slice(0, 200);
        const preset = providerPreset(account.provider as ProviderId);
        let password: string;
        try {
          password = await getPassword(account.email);
        } catch {
          return fail(
            `钥匙串里找不到 ${account.email} 的密码，请先在账号菜单里更新授权码`,
            400,
            cors,
          );
        }

        let built: ReturnType<typeof buildMessage>;
        try {
          built = buildMessage({
            from: {
              name: account.display_name || account.email.split("@")[0],
              address: account.email,
            },
            to: to.valid,
            cc: cc.valid,
            bcc: bcc.valid,
            subject,
            html,
            text,
            attachments,
            inReplyTo: typeof body.inReplyTo === "string" ? body.inReplyTo : null,
            references,
          });
        } catch (error) {
          return fail(errorMessage(error), 400, cors);
        }

        try {
          await sendSmtp({
            host: preset.smtpHost,
            port: preset.smtpPort,
            secure: preset.smtpSecure,
            auth: { user: account.email, pass: password },
            envelopeFrom: account.email,
            recipients: built.envelope,
            message: built.raw,
          });
        } catch (error) {
          if (error instanceof SmtpError) {
            log("smtp", `${account.email} send failed: ${error.message}`);
            return fail(error.message, 502, cors);
          }
          log("smtp", `${account.email} send failed: ${errorMessage(error)}`);
          return fail(`发件失败：${errorMessage(error)}`, 502, cors);
        }

        let sentMailbox: string | null = null;
        let warning: string | undefined;
        try {
          const appended = await manager.appendSent(account.id, built.raw);
          sentMailbox = appended.path;
        } catch (error) {
          warning = `邮件已发送，但没有保存到“已发送”：${errorMessage(error)}`;
          log("smtp", `${account.email} append sent failed: ${errorMessage(error)}`);
        }

        if (typeof body.draftId === "string" && body.draftId) {
          deleteDraft(body.draftId);
        }
        broadcast({ type: "mail", accountId: account.id });
        return json(
          {
            ok: true,
            messageId: built.messageId,
            accepted: built.envelope,
            sentMailbox,
            warning,
          },
          200,
          cors,
        );
      }

      // -------------------------------------------------------------- sync
      if (pathname === "/api/sync" && method === "POST") {
        const body = (await request.json()) as { accountId?: string; mailbox?: string };
        if (!body.accountId) return fail("缺少 accountId", 400, cors);
        const result = await manager.syncMailbox(body.accountId, body.mailbox || "INBOX");
        broadcast({ type: "mail", accountId: body.accountId });
        return json(result, 200, cors);
      }

      return fail("not found", 404, cors);
    } catch (error) {
      const message = errorMessage(error);
      console.error("[api]", request.method, pathname, message);
      return fail(message, 500, cors);
    }
  }

  const server = Bun.serve({
    hostname: HOST,
    port: PORT,
    fetch: handler,
  });

  return {
    server,
    broadcast,
    stop: () => {
      for (const client of clients) {
        clearInterval(client.keepAlive);
        try {
          client.controller.close();
        } catch {
          // ignore
        }
      }
      clients.clear();
      server.stop(true);
    },
  };
}

function sseResponse(
  request: Request,
  clients: Set<SseClient>,
  headers: Record<string, string>,
): Response {
  let client: SseClient | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const keepAlive = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          clearInterval(keepAlive);
        }
      }, 25_000);
      client = { controller, keepAlive };
      clients.add(client);
      controller.enqueue(encoder.encode(": connected\n\n"));
    },
    cancel() {
      if (client) {
        clearInterval(client.keepAlive);
        clients.delete(client);
      }
    },
  });

  request.signal.addEventListener("abort", () => {
    if (client) {
      clearInterval(client.keepAlive);
      clients.delete(client);
    }
  });

  return new Response(stream, {
    headers: {
      ...headers,
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const IMAGE_CACHE_LIMIT = 60;
const imageCache = new Map<string, { data: Uint8Array; type: string }>();

function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  if (version === 6) {
    const value = address.toLowerCase();
    return (
      value === "::" ||
      value === "::1" ||
      value.startsWith("fc") ||
      value.startsWith("fd") ||
      value.startsWith("fe80") ||
      value.startsWith("::ffff:")
    );
  }
  return true;
}

async function assertPublicHost(hostname: string): Promise<void> {
  const host = hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    throw new Error("blocked host");
  }
  const records = await lookup(host, { all: true });
  if (!records.length || records.some((record) => isPrivateAddress(record.address))) {
    throw new Error("blocked address");
  }
}

async function loadRemoteImage(
  rawUrl: string,
  redirects = 0,
  timeoutMs = 12_000,
): Promise<{ data: Uint8Array; type: string }> {
  const cached = imageCache.get(rawUrl);
  if (cached) return cached;

  const target = new URL(rawUrl);
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new Error("unsupported protocol");
  }
  await assertPublicHost(target.hostname);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(target, {
      redirect: "manual",
      signal: controller.signal,
      headers: {
        accept:
          "image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml,image/x-icon,image/vnd.microsoft.icon,image/*",
        "user-agent": "BunMail/0.1 (+local image proxy)",
      },
    });
  } finally {
    clearTimeout(timer);
  }

  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get("location");
    if (!location || redirects >= 3) throw new Error("too many redirects");
    return loadRemoteImage(
      new URL(location, target).toString(),
      redirects + 1,
      timeoutMs,
    );
  }

  if (!response.ok) throw new Error(`upstream ${response.status}`);
  const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (
    !/^image\/(png|jpeg|webp|gif|avif|bmp|svg\+xml|x-icon|vnd\.microsoft\.icon|ico|icon)$/.test(
      type,
    )
  ) {
    throw new Error(`unsupported content type ${type}`);
  }
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > MAX_IMAGE_BYTES) throw new Error("image too large");

  const data = new Uint8Array(await response.arrayBuffer());
  if (data.byteLength > MAX_IMAGE_BYTES) throw new Error("image too large");

  const result = { data, type };
  imageCache.set(rawUrl, result);
  if (imageCache.size > IMAGE_CACHE_LIMIT) {
    const oldest = imageCache.keys().next().value;
    if (oldest) imageCache.delete(oldest);
  }
  return result;
}

const AVATAR_CACHE_LIMIT = 200;
const avatarCache = new Map<
  string,
  { data: Uint8Array; type: string } | null
>();

function normalizeDomain(raw: string): string | null {
  const domain = raw.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
  if (
    !domain ||
    domain.length > 253 ||
    !domain.includes(".") ||
    domain.includes("..") ||
    !/^[a-z0-9.-]+$/.test(domain)
  ) {
    return null;
  }
  return domain;
}

async function loadAvatar(
  domain: string,
): Promise<{ data: Uint8Array; type: string } | null> {
  if (avatarCache.has(domain)) return avatarCache.get(domain) ?? null;

  // Mail often comes from a subdomain (notification.ucloud.cn); the brand
  // icon normally lives on the registrable-ish parent domain.
  const bases = [domain];
  const labels = domain.split(".");
  if (labels.length > 2) bases.push(labels.slice(1).join("."));

  const candidates = bases.flatMap((base) => [
    `https://${base}/favicon.ico`,
    `https://${base}/apple-touch-icon.png`,
  ]);
  for (const candidate of candidates) {
    try {
      const image = await loadRemoteImage(candidate, 0, 4_000);
      avatarCache.set(domain, image);
      if (avatarCache.size > AVATAR_CACHE_LIMIT) {
        const oldest = avatarCache.keys().next().value;
        if (oldest) avatarCache.delete(oldest);
      }
      return image;
    } catch {
      // try the next candidate; a missing favicon is normal
    }
  }

  avatarCache.set(domain, null);
  if (avatarCache.size > AVATAR_CACHE_LIMIT) {
    const oldest = avatarCache.keys().next().value;
    if (oldest) avatarCache.delete(oldest);
  }
  return null;
}

function safeJson(value: string): Array<{ name?: string; address: string }> {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function stringList(value: unknown): string[] {
  const source = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,;\n\r]+/) : [];
  return source
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function storedAttachments(value: string): OutgoingAttachment[] {
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item === "object")
      .map((item) => {
        const row = item as Record<string, unknown>;
        return {
          filename: typeof row.filename === "string" ? row.filename : "attachment",
          mimeType:
            typeof row.mimeType === "string" ? row.mimeType : "application/octet-stream",
          size: typeof row.size === "number" ? row.size : 0,
          dataBase64: typeof row.dataBase64 === "string" ? row.dataBase64 : "",
        };
      });
  } catch {
    return [];
  }
}

function draftView(row: DraftRow, includeContent = false): Draft {
  const attachments = storedAttachments(row.attachments_json);
  return {
    id: row.id,
    accountId: row.account_id,
    to: safeStringArray(row.to_json),
    cc: safeStringArray(row.cc_json),
    bcc: safeStringArray(row.bcc_json),
    subject: row.subject,
    // The list endpoint is only used for the "上次草稿" prompt; skip the
    // potentially multi-megabyte HTML/attachment payloads there.
    html: includeContent ? row.html : "",
    text: includeContent ? row.body : "",
    attachments: includeContent
      ? attachments
      : attachments.map((attachment) => ({ ...attachment, dataBase64: "" })),
    inReplyTo: row.in_reply_to,
    references: safeStringArray(row.references_json),
    updatedAt: row.updated_at,
  };
}

function normalizeOutgoingAttachments(input: unknown): OutgoingAttachment[] {
  if (input == null) return [];
  if (!Array.isArray(input)) throw new Error("附件格式无效");
  if (input.length > 20) throw new Error("附件数量不能超过 20 个");
  let total = 0;
  const out: OutgoingAttachment[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") throw new Error("附件格式无效");
    const row = item as Record<string, unknown>;
    const data = String(row.dataBase64 ?? "")
      .replace(/^data:[^;]+;base64,/, "")
      .replace(/\s+/g, "");
    if (!data) throw new Error("附件内容为空");
    if (data.length > 28 * 1024 * 1024) throw new Error("单个附件不能超过 20 MB");
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error("附件编码无效");
    const bytes = Buffer.from(data, "base64");
    if (bytes.byteLength > 20 * 1024 * 1024) throw new Error("单个附件不能超过 20 MB");
    total += bytes.byteLength;
    if (total > 25 * 1024 * 1024) throw new Error("附件总大小不能超过 25 MB");
    out.push({
      filename:
        typeof row.filename === "string" && row.filename.trim()
          ? row.filename.trim().slice(0, 180)
          : "attachment",
      mimeType:
        typeof row.mimeType === "string" && row.mimeType.trim()
          ? row.mimeType.trim().slice(0, 120)
          : "application/octet-stream",
      size: bytes.byteLength,
      dataBase64: data,
    });
  }
  return out;
}

function serveStatic(pathname: string): Response | null {
  if (!existsSync(WEB_DIST)) return null;
  const root = resolve(WEB_DIST);
  const target = resolve(join(WEB_DIST, pathname === "/" ? "index.html" : pathname));
  if (target.startsWith(root) && existsSync(target) && statSync(target).isFile()) {
    return new Response(Bun.file(target));
  }
  if (!pathname.includes(".")) {
    const index = join(WEB_DIST, "index.html");
    if (existsSync(index)) return new Response(Bun.file(index));
  }
  return null;
}
// ------------------------------------------------------------------ boot

if (import.meta.main) {
  mkdirSync(ATTACHMENTS_DIR, { recursive: true });
  initDb();

  let broadcastFn: (event: Record<string, unknown>) => void = () => {};
  const manager = new AccountManager((event) => broadcastFn(event));
  const handle = startServer(manager);
  broadcastFn = handle.broadcast;

  manager.startAll(listAccountRows());

  log("server", `${APP_NAME} API listening on http://${HOST}:${PORT}`);
  log("server", `data dir: ${ATTACHMENTS_DIR}`);

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log("server", "shutting down");
    for (const account of listAccountRows()) manager.stop(account.id);
    handle.stop();
    closeDb();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
