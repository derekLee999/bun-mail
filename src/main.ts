import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { join, resolve } from "node:path";
import { MAX_BATCH_THREADS, NO_SUBJECT_SENTINEL } from "../shared/types.ts";
import type {
  Account,
  CreateAccountInput,
  EmlContent,
  EmlExportEntry,
  Draft,
  DraftContent,
  Mailbox,
  MessageDetail,
  MicrosoftDeviceFlowStart,
  OutgoingAttachment,
  ProviderId,
  SaveDraftResult,
  ServerSettings,
  SendMessageInput,
  ThreadAction,
  ThreadDetail,
  ThreadSummary,
} from "../shared/types.ts";
import {
  APP_BUNDLE_PATH,
  APP_NAME,
  ATTACHMENTS_DIR,
  HIDDEN_CACHE_TRIM_MS,
  HOST,
  IDLE_SWEEP_INTERVAL_MS,
  PORT,
  RUNTIME_APP_VERSION,
  UPDATE_AUTO_CHECK,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_DOWNLOAD_DIR,
  UPDATE_FEED_URL,
  UPDATE_STARTUP_DELAY_MS,
  UPDATE_VERIFY_DOWNLOAD,
  WEB_DIST,
} from "./config.ts";
import {
  deleteAccountRow,
  deleteDraft,
  deleteDraftsByServerMessageId,
  deleteFromIndex,
  deleteMessageRow,
  getAccountRow,
  getAttachment,
  getDraft,
  getDraftByServerMessageId,
  getMailboxRow,
  getMessageBody,
  getMessageBodyRecord,
  getMessageByMessageId,
  getMessageRow,
  getThreadRow,
  indexMessage,
  insertAccount,
  listAccountRows,
  listAttachments,
  listDrafts,
  listMailboxRows,
  listMessagesByThread,
  listMessagesForThreads,
  listThreadRows,
  listUnsyncedDrafts,
  mailboxCounts,
  recomputeThread,
  saveDraft as saveDraftRow,
  saveMessageBody,
  setMessageShowImages,
  updateAccountAvatar,
  updateAccountNames,
  updateDraftMessageSummary,
  updateDraftServerLink,
  type AccountRow,
  type DraftRow,
  type MessageRow,
  type ThreadWithAccount,
} from "./db/repo.ts";
import {
  createRule,
  deleteRule,
  getRule,
  listRules,
  updateRule,
} from "./rules.ts";
import {
  deleteOAuthTokens,
  deletePassword,
  getPassword,
  savePassword,
} from "./auth/keychain.ts";
import {
  getMicrosoftAccessToken,
  getMicrosoftOAuthConfig,
  MicrosoftOAuthError,
  pollDeviceFlow,
  saveMicrosoftTokens,
  setMicrosoftClientId,
  startDeviceFlow,
} from "./auth/microsoft.ts";
import { AccountManager, testImapConnection, type FlagPatch } from "./imap/manager.ts";
import { markAllRead } from "./imap/read-all.ts";
import {
  exportAccountBackup,
  importAccountBackup,
} from "./accounts/transfer.ts";
import { UpdateManager } from "./update/manager.ts";
import {
  getAutostartStatus,
  setAutostartEnabled,
} from "./autostart.ts";
import {
  getNotificationSettings,
  refreshDockBadge,
  saveNotificationSettings,
  sendTestNotification,
} from "./notifications.ts";
import { dismissOtpForMessage, enrichOtpWithAi, refreshStoredOtpCodes } from "./otp.ts";
import {
  isCustomProvider,
  isOAuthProvider,
  normalizeCustomServers,
  PROVIDER_ORDER,
  parseServerSettings,
  resolveAccountServers,
  ServerSettingsError,
} from "./imap/providers.ts";
import { buildMessage, parseRecipientList } from "./smtp/mime.ts";
import { sendSmtp, SmtpError } from "./smtp/client.ts";
import { AppError, toNotice } from "./errors.ts";
import {
  avatarColor,
  emlFilename,
  errorMessage,
  log,
  makeSnippet,
  parseAddressList,
  uniqueFileName,
} from "./util.ts";
import { ByteLruCache } from "./util/lru-cache.ts";
import { closeDb, getDb, initDb } from "./db/index.ts";
import { idleForMs, looksLikeSleep, shouldTrimCaches, type IdleWindow } from "./idle.ts";
import { isAiProviderId, isTranslateTarget, type AiConfigInput, type AiModelListInput } from "../shared/translate.ts";
import type { ErrorParams, Notice } from "../shared/errors.ts";
import { isLocale } from "../shared/i18n/index.ts";
import { serverLocale, setServerLocale } from "./i18n.ts";
import { BMAIL_MAX_FILE_BYTES } from "../shared/bmail.ts";
import { senderNameFor as resolveSenderName } from "../shared/account.ts";
import {
  clearAi,
  disableAi,
  explainSelectionWithAi,
  getAiStatus,
  listAiModels,
  testAndSaveAi,
} from "./translate/ai.ts";
import {
  clearTranslationCache,
  clearTranslationMemory,
  translateSegments,
} from "./translate/index.ts";
import {
  createSignature,
  deleteSignature,
  setSignatureBelowQuote,
  setSignatureDefault,
  signatureState,
  updateSignature,
} from "./signatures.ts";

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

/** Actions a batch request may ask for; anything else is rejected outright. */
const THREAD_ACTIONS = new Set<ThreadAction>([
  "archive",
  "inbox",
  "spam",
  "notspam",
  "trash",
  "move",
  "delete",
  "read",
  "unread",
  "star",
  "unstar",
]);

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
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extra,
    },
  });
}

/**
 * A failed response: a code the UI phrases through `errors.<code>`, plus the
 * values it interpolates. `message` is only for untranslatable detail.
 */
function fail(
  code: string,
  status = 400,
  extra: Record<string, string> = {},
  params?: ErrorParams,
  message?: string,
): Response {
  const error: Notice = { code };
  if (params) error.params = params;
  if (message) error.message = message;
  return json({ error }, status, extra);
}

/**
 * Turns anything a route caught into a response. An `AppError` keeps its own
 * code and status; everything else (an imapflow / SMTP / TLS failure, a bug) is
 * `internal` with the raw text kept in `message`.
 */
function failFromError(
  error: unknown,
  cors: Record<string, string>,
  status = 500,
): Response {
  const notice = toNotice(error);
  return fail(
    notice.code,
    error instanceof AppError ? error.status : status,
    cors,
    notice.params,
    notice.message,
  );
}

/** The From name recipients will see; an unset sender name follows the label. */
function senderNameFor(row: AccountRow): string {
  return resolveSenderName({
    displayName: row.display_name,
    senderName: row.sender_name,
    email: row.email,
  });
}

export interface ServerHandle {
  server: ReturnType<typeof Bun.serve>;
  broadcast: (event: Record<string, unknown>) => void;
  stop: () => void;
}

export function startServer(manager: AccountManager, updates: UpdateManager): ServerHandle {
  const clients = new Set<SseClient>();

  // The Tauri shell passes the installed bundle path: the login item opens
  // exactly that copy. Dev servers and plain-browser previews have no bundle
  // and therefore report the setting as unsupported instead of writing a
  // login item that points at a build directory.
  const autostartOptions = { appBundlePath: APP_BUNDLE_PATH };

  // ------------------------------------------------------- idle reclamation
  //
  // A mail window that is not in use for a while (closed, minimized, occluded,
  // or open behind another app) is not reading anything, but its renderer and
  // this sidecar still hold every cache the last session warmed up. The
  // renderer reports whether the app is in use through `/api/app-state` (the
  // wire field keeps its `visible` name); the tier below then gives the
  // memory back:
  //
  //   * after HIDDEN_CACHE_TRIM_MS the byte caches (proxied images, sender
  //     favicons, hot translation strings) are dropped.
  //
  // The IMAP connections are never closed because the window is closed: they
  // are what brings the new mail in, so the app keeps receiving mail in the
  // background for as long as it runs.
  //
  // The tier is disabled by setting its threshold to 0.
  const idle: IdleWindow = { hiddenSince: null, lastRequestAt: Date.now() };
  // Trimming once per background period is enough: no renderer requests refill
  // the caches while the app is not in use.
  let trimmedForHiddenSince: number | null = null;
  // When the last sweep ran; a long gap means the machine was asleep.
  let lastSweepAt = Date.now();

  function hiddenForMs(now = Date.now()): number | null {
    if (idle.hiddenSince === null) return null;
    return Math.max(0, now - idle.hiddenSince);
  }

  function trimCaches(): number {
    const cachedBytes = imageCache.bytes + avatarCache.bytes;
    imageCache.clear();
    avatarCache.clear();
    clearTranslationMemory();
    try {
      // Return SQLite's page cache as well; it refills on the next query.
      getDb().exec("PRAGMA shrink_memory;");
    } catch {
      // A closed database at shutdown must not break the sweep.
    }
    // Freed buffers are only returned to the OS after a collection.
    try {
      Bun.gc(true);
    } catch {
      // Best effort: Bun.gc is available in every supported runtime.
    }
    return cachedBytes;
  }

  /**
   * Rebuilds the connections after the machine was asleep. The sockets of a
   * sleeping machine are usually dead, so the mail that arrived meanwhile is
   * only picked up when the connections are made again.
   */
  function reconnectAfterSleep(gapMs: number): void {
    const accounts = listAccountRows().filter((account) => !account.disabled);
    log(
      "idle",
      `the machine was asleep for about ${Math.round(gapMs / 60_000)} min; reconnecting ${accounts.length} account(s)`,
    );
    if (!accounts.length) return;
    manager.stopAll();
    manager.startAll(accounts);
  }

  function idleSweep(now = Date.now()): void {
    // The gap is consumed before anything else runs: a sweep that fails must
    // not ask for a reconnect on every tick.
    const gap = now - lastSweepAt;
    lastSweepAt = now;
    if (looksLikeSleep(gap, IDLE_SWEEP_INTERVAL_MS)) {
      reconnectAfterSleep(gap);
    }
    if (
      idle.hiddenSince !== null &&
      trimmedForHiddenSince !== idle.hiddenSince &&
      shouldTrimCaches(idle, now, HIDDEN_CACHE_TRIM_MS)
    ) {
      trimmedForHiddenSince = idle.hiddenSince;
      const bytes = trimCaches();
      if (bytes > 0) {
        const minutes = Math.round((hiddenForMs(now) ?? 0) / 60_000);
        log("idle", `released ${(bytes / 1_048_576).toFixed(1)} MB of caches after ${minutes} min out of use`);
      }
    }
  }

  function setWindowVisible(visible: boolean): void {
    if (visible) {
      if (idle.hiddenSince !== null) {
        log("idle", `window in use again after ${Math.round((hiddenForMs() ?? 0) / 1000)} s background`);
      }
      idle.hiddenSince = null;
      trimmedForHiddenSince = null;
      return;
    }
    // Repeated `false` reports (a reloaded renderer boots in the background)
    // must keep the original timestamp: the tiers are measured from when the
    // window stopped being in use, not from when the page was last reloaded.
    if (idle.hiddenSince === null) {
      idle.hiddenSince = Date.now();
      log("idle", "window out of use; caches will be reclaimed if it stays in the background");
    }
  }

  function idleSnapshot() {
    const now = Date.now();
    return {
      visible: idle.hiddenSince === null,
      hiddenForMs: hiddenForMs(now),
      idleForMs: idleForMs(idle, now),
      cacheBytes: imageCache.bytes + avatarCache.bytes,
      thresholds: { trimMs: HIDDEN_CACHE_TRIM_MS },
    };
  }

  let badgeTimer: ReturnType<typeof setTimeout> | null = null;

  /** Unread counts move with every sync and flag change; coalesce them. */
  function scheduleDockBadge() {
    if (badgeTimer) return;
    badgeTimer = setTimeout(() => {
      badgeTimer = null;
      refreshDockBadge();
    }, 300);
  }

  function broadcast(event: Record<string, unknown>) {
    scheduleDockBadge();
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
      senderName: row.sender_name || "",
      provider: row.provider as ProviderId,
      servers:
        row.provider === "imap"
          ? (parseServerSettings(row.servers_json) ?? undefined)
          : undefined,
      color: row.color,
      avatar: row.avatar || undefined,
      sortOrder: row.sort_order,
      disabled: Boolean(row.disabled),
      createdAt: row.created_at,
      status: manager.status(row.id),
    };
  }

  interface PendingOAuthFlow {
    flowId: string;
    deviceCode: string;
    userCode: string;
    verificationUri: string;
    expiresAt: number;
    nextPollAt: number;
    intervalMs: number;
    mode: "add" | "reauth";
    accountId?: string;
    displayName?: string;
    senderName?: string;
    avatar?: string;
  }

  // Device-code sign-ins are short-lived and live only in memory. A restart
  // simply means the user starts the Microsoft flow again.
  const pendingOAuthFlows = new Map<string, PendingOAuthFlow>();

  function pruneOAuthFlows(): void {
    const now = Date.now();
    for (const [id, flow] of pendingOAuthFlows) {
      if (flow.expiresAt <= now) pendingOAuthFlows.delete(id);
    }
    while (pendingOAuthFlows.size > 20) {
      const oldest = [...pendingOAuthFlows.values()].sort(
        (left, right) => left.expiresAt - right.expiresAt,
      )[0];
      pendingOAuthFlows.delete(oldest.flowId);
    }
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
      accountProvider: row.account_provider as ProviderId,
      subject: row.subject || NO_SUBJECT_SENTINEL,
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
      otpCode: row.otp_code ?? null,
      otpConfidence: row.otp_confidence ?? 0,
      otpDate: row.otp_date ?? null,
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
      replyTo: safeJson(row.reply_to_json),
      dateSent: row.date_sent,
      dateReceived: row.date_received,
      snippet: row.snippet,
      size: row.size,
      hasAttachment: Boolean(row.has_attachment),
      isUnread: Boolean(row.is_unread),
      isStarred: Boolean(row.is_starred),
      isAnswered: Boolean(row.is_answered),
      isDraft: Boolean(row.is_draft),
      bodyState: row.body_state,
      showImages: Boolean(row.show_images),
      otpCode: row.otp_code ?? null,
      otpConfidence: row.otp_confidence ?? 0,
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

    // Any request proves the renderer is alive and being used: it is the
    // fallback activity signal for the idle tier.
    idle.lastRequestAt = Date.now();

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
          return fail("request.forbidden_origin", 403, cors);
        }
        if (method !== "DELETE") {
          const length = request.headers.get("content-length") ?? "0";
          const hasBody =
            (length !== "0" && length !== "") ||
            Boolean(request.headers.get("transfer-encoding"));
          const type = (request.headers.get("content-type") ?? "").toLowerCase();
          if (hasBody && !type.startsWith("application/json")) {
            return fail("request.json_required", 415, cors);
          }
        }
      }

      if (pathname === "/api/health") {
        return json(
          { ok: true, name: APP_NAME, version: RUNTIME_APP_VERSION, idle: idleSnapshot() },
          200,
          cors,
        );
      }

      // The renderer reports whether its window is visible. Hidden windows are
      // the signal for the two idle reclamation tiers.
      if (pathname === "/api/app-state" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          visible?: unknown;
        } | null;
        if (typeof body?.visible !== "boolean") {
          return fail("request.visible_invalid", 400, cors);
        }
        setWindowVisible(body.visible);
        return json({ ok: true, idle: idleSnapshot() }, 200, cors);
      }

      // The web layer reports the language it resolved (system or chosen), so
      // the sidecar phrases its own texts and the shell's menu agree with it.
      if (pathname === "/api/locale" && method === "GET") {
        return json({ locale: serverLocale() }, 200, cors);
      }

      if (pathname === "/api/locale" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          locale?: unknown;
        } | null;
        if (!isLocale(body?.locale)) return fail("locale.invalid", 400, cors);
        setServerLocale(body.locale);
        return json({ ok: true, locale: serverLocale() }, 200, cors);
      }

      if (pathname === "/api/events" && method === "GET") {
        return sseResponse(request, clients, cors);
      }

      // ------------------------------------------------------------- updates
      if (pathname === "/api/update" && method === "GET") {
        return json(updates.snapshot(), 200, cors);
      }

      if (pathname === "/api/update/check" && method === "POST") {
        // Resolve asynchronously: the UI follows the SSE `update` events.
        void updates.check("manual");
        return json(updates.snapshot(), 202, cors);
      }

      if (pathname === "/api/update/download" && method === "POST") {
        void updates.downloadAndInstall();
        return json(updates.snapshot(), 202, cors);
      }

      if (pathname === "/api/update/dismiss" && method === "POST") {
        return json(updates.dismiss(), 200, cors);
      }

      // ----------------------------------------------------------- settings
      if (pathname === "/api/settings/autostart" && method === "GET") {
        return json(getAutostartStatus(autostartOptions), 200, cors);
      }

      if (pathname === "/api/settings/autostart" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          enabled?: unknown;
        } | null;
        if (typeof body?.enabled !== "boolean") {
          return fail("request.enabled_invalid", 400, cors);
        }
        try {
          return json(setAutostartEnabled(body.enabled, autostartOptions), 200, cors);
        } catch (error) {
          return failFromError(error, cors, 400);
        }
      }

      if (pathname === "/api/settings/notifications" && method === "GET") {
        return json(getNotificationSettings(), 200, cors);
      }

      if (pathname === "/api/settings/notifications" && method === "POST") {
        const body = (await request.json().catch(() => null)) as unknown;
        try {
          const saved = saveNotificationSettings(body);
          refreshDockBadge();
          return json(saved, 200, cors);
        } catch (error) {
          return failFromError(error, cors, 400);
        }
      }

      if (pathname === "/api/settings/notifications/test" && method === "POST") {
        sendTestNotification();
        return json({ ok: true }, 200, cors);
      }

      // --------------------------------------------------------- signatures
      //
      // Every mutating call answers with the whole state, so the settings page
      // and the composer never have to reconcile partial updates.
      if (pathname === "/api/signatures" && method === "GET") {
        return json(signatureState(), 200, cors);
      }

      if (pathname === "/api/signatures" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          name?: unknown;
          html?: unknown;
        } | null;
        try {
          createSignature(body ?? {});
          return json(signatureState(), 201, cors);
        } catch (error) {
          return failFromError(error, cors, 400);
        }
      }

      if (pathname === "/api/signatures/defaults" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          accountId?: unknown;
          kind?: unknown;
          signatureId?: unknown;
        } | null;
        const kind = body?.kind === "new" || body?.kind === "reply" ? body.kind : null;
        if (!kind) return fail("signature.kind_invalid", 400, cors);
        const signatureId =
          body?.signatureId === null || body?.signatureId === undefined
            ? null
            : String(body.signatureId);
        try {
          setSignatureDefault(String(body?.accountId ?? ""), kind, signatureId);
          return json(signatureState(), 200, cors);
        } catch (error) {
          return failFromError(error, cors, 400);
        }
      }

      if (pathname === "/api/signatures/below-quote" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          belowQuote?: unknown;
        } | null;
        if (typeof body?.belowQuote !== "boolean") {
          return fail("request.below_quote_invalid", 400, cors);
        }
        setSignatureBelowQuote(body.belowQuote);
        return json(signatureState(), 200, cors);
      }

      const signatureMatch = pathname.match(/^\/api\/signatures\/([^/]+)$/);
      if (signatureMatch && method === "PATCH") {
        const body = (await request.json().catch(() => null)) as {
          name?: unknown;
          html?: unknown;
        } | null;
        try {
          updateSignature(decodeURIComponent(signatureMatch[1]), body ?? {});
          return json(signatureState(), 200, cors);
        } catch (error) {
          return failFromError(error, cors, 400);
        }
      }

      if (signatureMatch && method === "DELETE") {
        try {
          deleteSignature(decodeURIComponent(signatureMatch[1]));
          return json(signatureState(), 200, cors);
        } catch (error) {
          return failFromError(error, cors, 404);
        }
      }

      if (!pathname.startsWith("/api/")) {
        const staticResponse = serveStatic(pathname);
        if (staticResponse) return staticResponse;
        return fail("request.not_found", 404, cors);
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
        if (!PROVIDER_ORDER.includes(provider)) {
          return fail("accounts.provider_unsupported", 400, cors);
        }
        if (isOAuthProvider(provider)) {
          return fail("accounts.oauth_required", 400, cors);
        }
        if (!email.includes("@")) return fail("accounts.email_invalid", 400, cors);
        if (!password) return fail("accounts.password_required", 400, cors);
        if (listAccountRows().some((account) => account.email === email)) {
          return fail("accounts.already_exists", 409, cors);
        }

        let servers: ServerSettings | undefined;
        if (isCustomProvider(provider)) {
          try {
            servers = normalizeCustomServers(body.servers, email);
          } catch (error) {
            if (error instanceof ServerSettingsError) {
              return fail(error.code, 400, cors, error.params);
            }
            throw error;
          }
        }

        const avatar = typeof body.avatar === "string" ? body.avatar.trim() : "";
        if (
          avatar &&
          (avatar.length > MAX_ACCOUNT_AVATAR_CHARS || !ACCOUNT_AVATAR_PATTERN.test(avatar))
        ) {
          return fail("accounts.avatar_invalid", 400, cors);
        }

        const displayName = (body.displayName ?? "").trim() || email.split("@")[0];
        const senderName = typeof body.senderName === "string" ? body.senderName.trim() : "";
        if (displayName.length > 60) {
          return fail("accounts.display_name_too_long", 400, cors, { max: 60 });
        }
        if (senderName.length > 60) {
          return fail("accounts.sender_name_too_long", 400, cors, { max: 60 });
        }

        await testImapConnection({ email, provider, password, servers });

        const id = crypto.randomUUID();
        const row: AccountRow = {
          id,
          email,
          display_name: displayName,
          sender_name: senderName,
          provider,
          servers_json: servers ? JSON.stringify(servers) : "{}",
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
          sender_name: row.sender_name,
          provider: row.provider,
          servers_json: row.servers_json,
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

      // ---------------------------------------------------- account backup
      if (pathname === "/api/accounts/export" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          password?: unknown;
        } | null;
        if (typeof body?.password !== "string") {
          return fail("bmail.password_required", 400, cors);
        }
        try {
          const result = await exportAccountBackup(listAccountRows(), body.password);
          return json(result, 200, cors);
        } catch (error) {
          return failFromError(error, cors, 400);
        }
      }

      if (pathname === "/api/accounts/import" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          content?: unknown;
          password?: unknown;
        } | null;
        if (typeof body?.content !== "string" || !body.content) {
          return fail("bmail.file_required", 400, cors);
        }
        if (Buffer.byteLength(body.content) > BMAIL_MAX_FILE_BYTES) {
          return fail("bmail.file_too_large", 400, cors, {
            max: BMAIL_MAX_FILE_BYTES / 1024 / 1024,
          });
        }
        if (typeof body.password !== "string" || !body.password) {
          return fail("bmail.open_password_required", 400, cors);
        }
        try {
          const result = await importAccountBackup(
            body.content,
            body.password,
            manager,
          );
          return json(result, 200, cors);
        } catch (error) {
          return failFromError(error, cors, 400);
        }
      }

      // ----------------------------------------------------------- rules
      //
      // The filing rules of an account. A rule lives in the local database
      // and the mail it files is moved or copied on the server, so a rule
      // always names a folder of its account.
      if (pathname === "/api/rules" && method === "GET") {
        const accountId = url.searchParams.get("account") ?? "";
        if (!accountId) return fail("accounts.not_found", 400, cors);
        return json({ rules: listRules(accountId) }, 200, cors);
      }

      if (pathname === "/api/rules" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          accountId?: unknown;
          name?: unknown;
          enabled?: unknown;
          targetPath?: unknown;
          keepInInbox?: unknown;
          conditions?: unknown;
        } | null;
        try {
          return json(createRule(String(body?.accountId ?? ""), body ?? {}), 201, cors);
        } catch (error) {
          return failFromError(error, cors, 400);
        }
      }

      const ruleMatch = pathname.match(/^\/api\/rules\/([^/]+)$/);
      if (ruleMatch && method === "PATCH") {
        const id = decodeURIComponent(ruleMatch[1]);
        const body = (await request.json().catch(() => null)) as {
          name?: unknown;
          enabled?: unknown;
          targetPath?: unknown;
          keepInInbox?: unknown;
          conditions?: unknown;
        } | null;
        try {
          return json(updateRule(id, body ?? {}), 200, cors);
        } catch (error) {
          return failFromError(error, cors, 400);
        }
      }

      if (ruleMatch && method === "DELETE") {
        const id = decodeURIComponent(ruleMatch[1]);
        try {
          deleteRule(id);
          return json({ ok: true }, 200, cors);
        } catch (error) {
          return failFromError(error, cors, 400);
        }
      }

      // Runs a rule over the mail that is already in the inbox, the way it
      // runs over mail that arrives.
      const ruleApplyMatch = pathname.match(/^\/api\/rules\/([^/]+)\/apply$/);
      if (ruleApplyMatch && method === "POST") {
        const id = decodeURIComponent(ruleApplyMatch[1]);
        const rule = getRule(id);
        if (!rule) return fail("rule.not_found", 404, cors);
        try {
          const result = await manager.applyRulesToInbox(rule.accountId, id);
          return json(result, 200, cors);
        } catch (error) {
          return failFromError(error, cors, 500);
        }
      }

      const accountMatch = pathname.match(/^\/api\/accounts\/([^/]+)$/);
      if (accountMatch && method === "DELETE") {
        const id = accountMatch[1];
        const row = getAccountRow(id);
        if (!row) return fail("accounts.not_found", 404, cors);
        manager.stop(id);
        await deletePassword(row.email).catch(() => {});
        await deleteOAuthTokens(row.email).catch(() => {});
        deleteAccountRow(id);
        rmSync(join(ATTACHMENTS_DIR, id), { recursive: true, force: true });
        return json({ ok: true }, 200, cors);
      }

      const reconnectMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/reconnect$/);
      if (reconnectMatch && method === "POST") {
        const id = reconnectMatch[1];
        const row = getAccountRow(id);
        if (!row) return fail("accounts.not_found", 404, cors);
        manager.start(row);
        return json({ ok: true }, 200, cors);
      }

      const passwordMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/password$/);
      if (passwordMatch && method === "POST") {
        const id = passwordMatch[1];
        const row = getAccountRow(id);
        if (!row) return fail("accounts.not_found", 404, cors);
        const provider = row.provider as ProviderId;
        if (isOAuthProvider(provider)) {
          return fail("accounts.oauth_reauth_required", 400, cors);
        }
        const body = (await request.json()) as { password?: string };
        const password = body.password ?? "";
        if (!password) return fail("accounts.password_required", 400, cors);
        await testImapConnection({
          email: row.email,
          password,
          provider,
          servers: resolveAccountServers(row),
        });
        await savePassword(row.email, password);
        manager.start(row);
        return json({ ok: true }, 200, cors);
      }

      // ------------------------------------------- Microsoft account login
      if (pathname === "/api/oauth/microsoft" && method === "GET") {
        return json(getMicrosoftOAuthConfig(), 200, cors);
      }

      if (pathname === "/api/oauth/microsoft" && method === "POST") {
        const body = (await request.json()) as { clientId?: unknown };
        try {
          return json(
            setMicrosoftClientId(typeof body.clientId === "string" ? body.clientId : ""),
            200,
            cors,
          );
        } catch (error) {
          return failFromError(error, cors, 400);
        }
      }

      if (pathname === "/api/oauth/microsoft/start" && method === "POST") {
        const body = (await request.json()) as {
          mode?: unknown;
          accountId?: unknown;
          displayName?: unknown;
          senderName?: unknown;
          avatar?: unknown;
        };
        const mode = body.mode === "reauth" ? "reauth" : "add";
        let account: AccountRow | null = null;
        if (mode === "reauth") {
          const accountId = typeof body.accountId === "string" ? body.accountId : "";
          account = getAccountRow(accountId);
          if (!account) return fail("accounts.not_found", 404, cors);
          if (account.provider !== "outlook") {
            return fail("accounts.microsoft_not_needed", 400, cors);
          }
        }
        const avatar = typeof body.avatar === "string" ? body.avatar.trim() : "";
        if (
          avatar &&
          (avatar.length > MAX_ACCOUNT_AVATAR_CHARS || !ACCOUNT_AVATAR_PATTERN.test(avatar))
        ) {
          return fail("accounts.avatar_invalid", 400, cors);
        }
        const displayName =
          typeof body.displayName === "string" ? body.displayName.trim() : "";
        const senderName = typeof body.senderName === "string" ? body.senderName.trim() : "";
        if (displayName.length > 60) {
          return fail("accounts.display_name_too_long", 400, cors, { max: 60 });
        }
        if (senderName.length > 60) {
          return fail("accounts.sender_name_too_long", 400, cors, { max: 60 });
        }

        let flow: Awaited<ReturnType<typeof startDeviceFlow>>;
        try {
          flow = await startDeviceFlow();
        } catch (error) {
          return failFromError(error, cors, 400);
        }
        pruneOAuthFlows();
        const flowId = crypto.randomUUID();
        pendingOAuthFlows.set(flowId, {
          flowId,
          deviceCode: flow.deviceCode,
          userCode: flow.userCode,
          verificationUri: flow.verificationUri,
          expiresAt: Date.now() + flow.expiresIn * 1_000,
          nextPollAt: Date.now() + flow.interval * 1_000,
          intervalMs: flow.interval * 1_000,
          mode,
          accountId: account?.id,
          displayName,
          senderName,
          avatar,
        });
        const start: MicrosoftDeviceFlowStart = {
          flowId,
          userCode: flow.userCode,
          verificationUri: flow.verificationUri,
          expiresIn: flow.expiresIn,
          interval: flow.interval,
        };
        return json(start, 200, cors);
      }

      if (pathname === "/api/oauth/microsoft/poll" && method === "POST") {
        const body = (await request.json()) as { flowId?: unknown };
        const flowId = typeof body.flowId === "string" ? body.flowId : "";
        const flow = pendingOAuthFlows.get(flowId);
        if (!flow) return fail("microsoft.flow_expired", 410, cors);
        if (Date.now() >= flow.expiresAt) {
          pendingOAuthFlows.delete(flowId);
          return fail("microsoft.device_code_expired", 410, cors);
        }
        if (Date.now() < flow.nextPollAt) {
          return json(
            {
              status: "pending",
              retryAfter: Math.max(1, Math.ceil((flow.nextPollAt - Date.now()) / 1_000)),
            },
            200,
            cors,
          );
        }

        let result: Awaited<ReturnType<typeof pollDeviceFlow>>;
        try {
          result = await pollDeviceFlow(flow.deviceCode);
        } catch (error) {
          if (error instanceof MicrosoftOAuthError) {
            if (error.kind === "expired_token" || error.kind === "access_denied") {
              pendingOAuthFlows.delete(flowId);
            }
          }
          return failFromError(error, cors, 400);
        }
        if (result.status === "pending") {
          flow.nextPollAt = Date.now() + flow.intervalMs;
          return json(
            { status: "pending", retryAfter: Math.ceil(flow.intervalMs / 1_000) },
            200,
            cors,
          );
        }
        if (result.status === "slow_down") {
          flow.intervalMs += 5_000;
          flow.nextPollAt = Date.now() + flow.intervalMs;
          return json(
            { status: "slow_down", retryAfter: Math.ceil(flow.intervalMs / 1_000) },
            200,
            cors,
          );
        }

        const { tokens, identity } = result;
        pendingOAuthFlows.delete(flowId);

        if (flow.mode === "reauth" && flow.accountId) {
          const account = getAccountRow(flow.accountId);
          if (!account) return fail("accounts.not_found", 404, cors);
          if (identity.email !== account.email) {
            return fail("microsoft.account_mismatch", 400, cors, { email: account.email });
          }
          try {
            await testImapConnection({
              email: account.email,
              provider: "outlook",
              accessToken: tokens.accessToken,
            });
          } catch (error) {
            return fail("microsoft.connect_failed", 502, cors, { detail: errorMessage(error) });
          }
          await saveMicrosoftTokens(account.email, tokens);
          manager.stop(account.id);
          manager.start(account);
          return json({ status: "connected", account: accountView(account) }, 200, cors);
        }

        const email = identity.email;
        if (listAccountRows().some((item) => item.email === email)) {
          return fail("accounts.already_exists", 409, cors);
        }
        try {
          await testImapConnection({
            email,
            provider: "outlook",
            accessToken: tokens.accessToken,
          });
        } catch (error) {
          return fail("microsoft.connect_failed", 502, cors, { detail: errorMessage(error) });
        }
        const row: AccountRow = {
          id: crypto.randomUUID(),
          email,
          display_name:
            flow.displayName || (identity.name || email.split("@")[0]).slice(0, 60),
          sender_name: flow.senderName ?? "",
          provider: "outlook",
          servers_json: "{}",
          color: avatarColor(email),
          avatar: flow.avatar ?? "",
          sort_order: listAccountRows().length,
          disabled: 0,
          created_at: new Date().toISOString(),
        };
        await saveMicrosoftTokens(email, tokens);
        insertAccount({
          id: row.id,
          email: row.email,
          display_name: row.display_name,
          sender_name: row.sender_name,
          provider: row.provider,
          servers_json: row.servers_json,
          color: row.color,
          avatar: row.avatar,
          sort_order: row.sort_order,
          created_at: row.created_at,
        });
        manager.start(row);
        return json({ status: "connected", account: accountView(row) }, 201, cors);
      }

      const nameMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/name$/);
      if (nameMatch && method === "POST") {
        const id = nameMatch[1];
        const row = getAccountRow(id);
        if (!row) return fail("accounts.not_found", 404, cors);
        const body = (await request.json()) as {
          displayName?: string;
          senderName?: unknown;
        };
        const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
        if (!displayName) return fail("accounts.display_name_required", 400, cors);
        if (displayName.length > 60) {
          return fail("accounts.display_name_too_long", 400, cors, { max: 60 });
        }
        // An omitted senderName keeps the current value; an explicit empty
        // string clears it so the display name is used again.
        let senderName = row.sender_name;
        if (typeof body.senderName === "string") {
          senderName = body.senderName.trim();
          if (senderName.length > 60) {
            return fail("accounts.sender_name_too_long", 400, cors, { max: 60 });
          }
        }
        updateAccountNames(id, displayName, senderName);
        return json(
          accountView({ ...row, display_name: displayName, sender_name: senderName }),
          200,
          cors,
        );
      }

      const avatarMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/avatar$/);
      if (avatarMatch && method === "POST") {
        const id = avatarMatch[1];
        const row = getAccountRow(id);
        if (!row) return fail("accounts.not_found", 404, cors);
        const body = (await request.json()) as { avatar?: string };
        const avatar = typeof body.avatar === "string" ? body.avatar.trim() : "";
        if (
          avatar &&
          (avatar.length > MAX_ACCOUNT_AVATAR_CHARS || !ACCOUNT_AVATAR_PATTERN.test(avatar))
        ) {
          return fail("accounts.avatar_invalid", 400, cors);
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

      // Folders live on the server: the settings page creates them, files
      // other folders under them and removes them again.
      if (pathname === "/api/mailboxes" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          accountId?: unknown;
          name?: unknown;
          parentPath?: unknown;
        } | null;
        const accountId = typeof body?.accountId === "string" ? body.accountId : "";
        if (!accountId || !getAccountRow(accountId)) {
          return fail("accounts.not_found", 404, cors);
        }
        try {
          const box = await manager.createMailbox(
            accountId,
            typeof body?.name === "string" ? body.name : "",
            typeof body?.parentPath === "string" && body.parentPath
              ? body.parentPath
              : undefined,
          );
          return json({ ok: true, path: box.path }, 201, cors);
        } catch (error) {
          return failFromError(error, cors, 500);
        }
      }

      if (pathname === "/api/mailboxes" && method === "PATCH") {
        const body = (await request.json().catch(() => null)) as {
          accountId?: unknown;
          path?: unknown;
          parentPath?: unknown;
          name?: unknown;
        } | null;
        const accountId = typeof body?.accountId === "string" ? body.accountId : "";
        const path = typeof body?.path === "string" ? body.path : "";
        if (!accountId || !path) {
          return fail("mailbox.account_or_path_required", 400, cors);
        }
        if (!getAccountRow(accountId)) return fail("accounts.not_found", 404, cors);
        try {
          const box = await manager.moveMailbox(
            accountId,
            path,
            typeof body?.parentPath === "string" ? body.parentPath : null,
            typeof body?.name === "string" ? body.name : undefined,
          );
          return json({ ok: true, path: box.path }, 200, cors);
        } catch (error) {
          return failFromError(error, cors, 500);
        }
      }

      if (pathname === "/api/mailboxes" && method === "DELETE") {
        const accountId = url.searchParams.get("account") ?? "";
        const path = url.searchParams.get("path") ?? "";
        if (!accountId || !path) {
          return fail("mailbox.account_or_path_required", 400, cors);
        }
        if (!getAccountRow(accountId)) return fail("accounts.not_found", 404, cors);
        try {
          await manager.deleteMailbox(accountId, path);
          return json({ ok: true }, 200, cors);
        } catch (error) {
          return failFromError(error, cors, 500);
        }
      }

      // "Mark all read" exists only for the inbox (one account's or the unified
      // one) and for the spam folder; `markAllRead` decides what a request
      // reaches and reports the folders it could not store the flag on.
      if (pathname === "/api/mailboxes/read-all" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          accountId?: unknown;
          path?: unknown;
        } | null;
        try {
          const result = await markAllRead(
            manager,
            {
              accountId: typeof body?.accountId === "string" ? body.accountId : undefined,
              path: typeof body?.path === "string" ? body.path : undefined,
            },
            (accountId) => broadcast({ type: "mail", accountId }),
          );
          return json({ ok: true, ...result }, 200, cors);
        } catch (error) {
          return failFromError(error, cors);
        }
      }

      // Emptying a folder cannot be undone, so only Trash and Spam qualify.
      if (pathname === "/api/mailboxes/empty" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          accountId?: unknown;
          path?: unknown;
        } | null;
        const accountId = typeof body?.accountId === "string" ? body.accountId : "";
        const path = typeof body?.path === "string" ? body.path : "";
        if (!accountId || !path) return fail("mailbox.account_or_path_required", 400, cors);
        if (!getMailboxRow(accountId, path)) return fail("mailbox.not_found", 404, cors);
        const deleted = await manager.emptyMailbox(accountId, path);
        return json({ ok: true, deleted }, 200, cors);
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

        let view: "unified" | "account" | "mailbox" | "sent" | "search" | "flagged" =
          "unified";
        if (q) view = "search";
        else if (mailboxPath) view = "mailbox";
        else if (viewParam === "sent") view = "sent";
        else if (viewParam === "flagged") view = "flagged";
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
        if (!thread) return fail("thread.not_found", 404, cors);
        const messages = listMessagesByThread(threadId).map(messageView);
        const detail: ThreadDetail = { thread: threadView(thread), messages };
        return json(detail, 200, cors);
      }

      // The list rows are conversations; both actions apply to every message
      // so a right-click on a thread behaves like the whole thread was chosen.
      const threadFlagsMatch = pathname.match(/^\/api\/threads\/(\d+)\/flags$/);
      if (threadFlagsMatch && method === "POST") {
        const threadId = Number(threadFlagsMatch[1]);
        const thread = getThreadRow(threadId);
        if (!thread) return fail("thread.not_found", 404, cors);
        const patch = (await request.json()) as FlagPatch;
        await manager.setThreadFlags(thread.account_id, threadId, patch);
        return json({ ok: true }, 200, cors);
      }

      const threadDeleteMatch = pathname.match(/^\/api\/threads\/(\d+)\/delete$/);
      if (threadDeleteMatch && method === "POST") {
        const threadId = Number(threadDeleteMatch[1]);
        const thread = getThreadRow(threadId);
        if (!thread) return fail("thread.not_found", 404, cors);
        const body = (await request.json().catch(() => ({}))) as {
          permanent?: boolean;
        };
        const result = await manager.deleteThread(thread.account_id, threadId, {
          permanent: body.permanent === true,
        });
        return json({ ok: true, ...result }, 200, cors);
      }

      const threadMoveMatch = pathname.match(/^\/api\/threads\/(\d+)\/move$/);
      if (threadMoveMatch && method === "POST") {
        const threadId = Number(threadMoveMatch[1]);
        const thread = getThreadRow(threadId);
        if (!thread) return fail("thread.not_found", 404, cors);
        const body = (await request.json().catch(() => null)) as {
          target?: unknown;
          sources?: unknown;
        } | null;
        const target = typeof body?.target === "string" ? body.target.trim() : "";
        if (!target) return fail("mailbox.target_required", 400, cors);
        const result = await manager.moveThread(
          thread.account_id,
          threadId,
          target,
          stringList(body?.sources),
        );
        return json({ ok: true, ...result }, 200, cors);
      }

      // One action for many conversations. The request itself is all-or-nothing
      // (a malformed body changes nothing); each conversation then reports its
      // own outcome, so one offline account does not undo the whole selection.
      if (pathname === "/api/threads/batch" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          threadIds?: unknown;
          action?: unknown;
          target?: unknown;
          sources?: unknown;
        } | null;
        const threadIds = Array.isArray(body?.threadIds)
          ? [
              ...new Set(
                body.threadIds
                  .map((id) => Number(id))
                  .filter((id) => Number.isInteger(id) && id > 0),
              ),
            ]
          : [];
        if (!threadIds.length) return fail("thread.none_selected", 400, cors);
        // One ceiling for every batch action: fifty conversations.
        if (threadIds.length > MAX_BATCH_THREADS) {
          return fail("thread.batch_too_large", 400, cors, { max: MAX_BATCH_THREADS });
        }
        const action = typeof body?.action === "string" ? body.action : "";
        if (!THREAD_ACTIONS.has(action as ThreadAction)) {
          return fail("thread.action_unsupported", 400, cors);
        }
        const results = await manager.batchThreads(threadIds, action as ThreadAction, {
          target: typeof body?.target === "string" ? body.target : undefined,
          sources: stringList(body?.sources),
        });
        return json({ ok: true, results }, 200, cors);
      }

      // What an export would write. The file names are built here so the shell
      // only has to put bytes on disk, and the same fifty-message ceiling
      // applies as to every other batch action.
      if (pathname === "/api/threads/eml" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          threadIds?: unknown;
        } | null;
        const threadIds = Array.isArray(body?.threadIds)
          ? [
              ...new Set(
                body.threadIds
                  .map((id) => Number(id))
                  .filter((id) => Number.isInteger(id) && id > 0),
              ),
            ]
          : [];
        if (!threadIds.length) return fail("thread.none_selected", 400, cors);
        if (threadIds.length > MAX_BATCH_THREADS) {
          return fail("thread.batch_too_large", 400, cors, { max: MAX_BATCH_THREADS });
        }

        const rows = listMessagesForThreads(threadIds);
        const taken = new Set<string>();
        const files: EmlExportEntry[] = [];
        for (const row of rows) {
          files.push({
            messageId: row.id,
            filename: uniqueFileName(
              emlFilename(row.subject, row.date_sent ?? row.sort_date, row.uid),
              taken,
            ),
          });
        }
        return json({ files }, 200, cors);
      }

      // One message exactly as the server stores it, for the shell to write.
      const emlMatch = pathname.match(/^\/api\/messages\/(\d+)\/eml$/);
      if (emlMatch && method === "POST") {
        const messageId = Number(emlMatch[1]);
        const row = getMessageRow(messageId);
        if (!row) return fail("message.not_found", 404, cors);
        const source = await manager.downloadSource(row.account_id, messageId);
        const content: EmlContent = {
          filename: emlFilename(row.subject, row.date_sent ?? row.sort_date, row.uid),
          contentBase64: source.toString("base64"),
        };
        return json(content, 200, cors);
      }

      // --------------------------------------------------------- open browser
      if (pathname === "/api/open-external" && method === "POST") {
        const body = (await request.json()) as { url?: unknown };
        const raw = typeof body.url === "string" ? body.url : "";
        let target: URL;
        try {
          target = new URL(raw);
        } catch {
          return fail("link.invalid", 400, cors);
        }
        if (raw.length > 4096 || !/^https?:$/.test(target.protocol)) {
          return fail("link.scheme_unsupported", 400, cors);
        }
        try {
          Bun.spawn(["open", target.toString()], {
            stdout: "ignore",
            stderr: "ignore",
          });
          return json({ ok: true }, 200, cors);
        } catch (error) {
          return fail("link.open_failed", 500, cors, { detail: errorMessage(error) });
        }
      }

      // ------------------------------------------------------------ avatars
      if (pathname === "/api/avatar" && method === "GET") {
        const domain = normalizeDomain(url.searchParams.get("domain") ?? "");
        if (!domain) return fail("avatar.domain_invalid", 400, cors);
        const avatar = await loadAvatar(domain);
        if (!avatar) {
          return new Response(null, {
            status: 404,
            headers: { ...cors, "cache-control": "no-store" },
          });
        }
        return new Response(avatar.data as unknown as BodyInit, {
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
          return fail("image.url_required", 400, cors);
        }
        try {
          const image = await singleFlight(imageLoads, rawUrl, () =>
            loadRemoteImage(rawUrl),
          );
          return new Response(image.data as unknown as BodyInit, {
            headers: {
              ...cors,
              "content-type": image.type,
              "cache-control": "private, max-age=86400",
            },
          });
        } catch (error) {
          log("api", `image proxy failed: ${errorMessage(error)}`);
          return fail("image.load_failed", 502, cors);
        }
      }

      // -------------------------------------------------------- translation
      if (pathname === "/api/translate/explain" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          text?: unknown;
          target?: unknown;
          context?: unknown;
          subject?: unknown;
        } | null;
        if (!isTranslateTarget(body?.target)) {
          return fail("translate.target_unsupported", 400, cors);
        }
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text) return fail("ai.selection_required", 400, cors);
        if (text.length > 3_000) {
          return fail("ai.selection_too_long", 400, cors);
        }
        try {
          const explanation = await explainSelectionWithAi({
            text,
            target: body.target,
            context: typeof body.context === "string" ? body.context : undefined,
            subject: typeof body.subject === "string" ? body.subject : undefined,
          });
          return json(explanation, 200, cors);
        } catch (error) {
          log("api", `AI explanation failed: ${errorMessage(error)}`);
          return failFromError(error, cors, 502);
        }
      }

      if (pathname === "/api/translate/ai" && method === "GET") {
        return json(await getAiStatus(), 200, cors);
      }

      if (pathname === "/api/translate/ai/test" && method === "POST") {
        const body = (await request.json()) as AiConfigInput;
        try {
          const result = await testAndSaveAi(body);
          clearTranslationCache();
          return json(result, 200, cors);
        } catch (error) {
          log("api", `AI test failed: ${errorMessage(error)}`);
          return failFromError(error, cors, 502);
        }
      }

      if (pathname === "/api/translate/ai/models" && method === "POST") {
        const body = (await request.json()) as AiModelListInput;
        try {
          return json({ models: await listAiModels(body) }, 200, cors);
        } catch (error) {
          log("api", `AI model list failed: ${errorMessage(error)}`);
          return failFromError(error, cors, 502);
        }
      }

      if (pathname === "/api/translate/ai/disable" && method === "POST") {
        const body = (await request.json().catch(() => null)) as {
          provider?: unknown;
        } | null;
        if (!isAiProviderId(body?.provider)) {
          return fail("ai.provider_required", 400, cors);
        }
        try {
          const status = await disableAi(body.provider);
          clearTranslationCache();
          return json(status, 200, cors);
        } catch (error) {
          log("api", `AI disable failed: ${errorMessage(error)}`);
          return failFromError(error, cors, 400);
        }
      }

      if (pathname === "/api/translate/ai" && method === "DELETE") {
        const provider = url.searchParams.get("provider");
        if (!isAiProviderId(provider)) {
          return fail("ai.provider_required", 400, cors);
        }
        try {
          const status = await clearAi(provider);
          clearTranslationCache();
          return json(status, 200, cors);
        } catch (error) {
          log("api", `AI clear failed: ${errorMessage(error)}`);
          return failFromError(error, cors, 400);
        }
      }

      if (pathname === "/api/translate" && method === "POST") {
        const body = (await request.json()) as {
          target?: unknown;
          segments?: unknown;
          format?: unknown;
        };
        if (!isTranslateTarget(body.target)) {
          return fail("translate.target_unsupported", 400, cors);
        }
        if (
          !Array.isArray(body.segments) ||
          body.segments.length === 0 ||
          body.segments.length > 64
        ) {
          return fail("translate.segment_count", 400, cors, { min: 1, max: 64 });
        }
        const segments: string[] = [];
        let totalChars = 0;
        for (const value of body.segments) {
          if (typeof value !== "string" || value.length > 12_000) {
            return fail("translate.segment_invalid", 400, cors);
          }
          totalChars += value.length;
          segments.push(value);
        }
        if (totalChars > 120_000) {
          return fail("translate.too_long", 413, cors);
        }

        const format = body.format === "html" ? "html" : "text";
        try {
          const result = await translateSegments(segments, body.target, format);
          return json(result, 200, cors);
        } catch (error) {
          log("api", `translate failed: ${errorMessage(error)}`);
          return failFromError(error, cors, 502);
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

      // ------------------------------------------------------------ prefetch
      if (pathname === "/api/prefetch" && method === "POST") {
        const body = (await request.json().catch(() => null)) as { threadIds?: number[] } | null;
        const ids = Array.isArray(body?.threadIds)
          ? [...new Set(body.threadIds.filter((id) => Number.isFinite(id)))].slice(0, 80)
          : [];
        const byAccount = new Map<string, number[]>();
        for (const threadId of ids) {
          const thread = getThreadRow(threadId);
          if (!thread) continue;
          const messages = listMessagesByThread(threadId);
          const latest = messages[messages.length - 1];
          if (!latest || latest.body_state === 1) continue;
          if (latest.is_draft || latest.role === "drafts") continue;
          const list = byAccount.get(thread.account_id) ?? [];
          list.push(latest.id);
          byAccount.set(thread.account_id, list);
        }
        for (const [accountId, messageIds] of byAccount) manager.prefetch(accountId, messageIds);
        return json({ ok: true }, 200, cors);
      }

      // ---------------------------------------------------------- messages
      const bodyMatch = pathname.match(/^\/api\/messages\/(\d+)\/body$/);
      if (bodyMatch && method === "POST") {
        const messageId = Number(bodyMatch[1]);
        const row = getMessageRow(messageId);
        if (!row) return fail("message.not_found", 404, cors);
        const cached = getMessageBody(messageId);
        if (cached) return json(cached, 200, cors);
        const body = await manager.loadBody(row.account_id, messageId);
        // The code is often only in the body. That read just taught the row
        // something the open reader does not have yet, so tell the UI to pull
        // the message again instead of leaving the bar empty.
        const after = getMessageRow(messageId);
        if (after?.otp_code && !row.otp_code) {
          broadcast({ type: "thread", accountId: row.account_id, threadId: row.thread_id });
        }
        // A model may still be able to read a body the rules could not.
        void enrichOtpWithAi(messageId)
          .then((found) => {
            if (!found) return;
            broadcast({ type: "thread", accountId: row.account_id, threadId: row.thread_id });
          })
          .catch(() => {});
        return json(body, 200, cors);
      }

      // "This is not a code": the sender's mail of this shape stops being read
      // for codes, and every copy already stored loses its code.
      const otpDismissMatch = pathname.match(/^\/api\/messages\/(\d+)\/otp\/dismiss$/);
      if (otpDismissMatch && method === "POST") {
        const messageId = Number(otpDismissMatch[1]);
        dismissOtpForMessage(messageId);
        broadcast({ type: "mail", accountId: getMessageRow(messageId)?.account_id });
        return json({ ok: true }, 200, cors);
      }

      const draftContentMatch = pathname.match(/^\/api\/messages\/(\d+)\/draft$/);
      if (draftContentMatch && method === "POST") {
        const messageId = Number(draftContentMatch[1]);
        const row = getMessageRow(messageId);
        if (!row) return fail("draft.not_found", 404, cors);
        if (!row.is_draft && row.role !== "drafts") {
          return fail("draft.not_a_draft", 400, cors);
        }
        // Drafts written here have a richer local working copy (data-URL
        // images, original attachments, Bcc). Prefer it so reopening works
        // offline and does not round-trip through IMAP.
        const localDraft = getDraftByServerMessageId(messageId);
        if (localDraft) {
          const localContent: DraftContent = {
            messageId,
            threadId: row.thread_id,
            accountId: row.account_id,
            draftId: localDraft.id,
            to: safeStringArray(localDraft.to_json),
            cc: safeStringArray(localDraft.cc_json),
            bcc: safeStringArray(localDraft.bcc_json),
            subject: localDraft.subject,
            html: localDraft.html,
            text: localDraft.body,
            attachments: storedAttachments(localDraft.attachments_json),
            inReplyTo: localDraft.in_reply_to,
            references: safeStringArray(localDraft.references_json),
          };
          return json(localContent, 200, cors);
        }
        if (!getMessageBodyRecord(messageId)) {
          await manager.loadBody(row.account_id, messageId);
        }
        const stored = getMessageBodyRecord(messageId);
        const headers = stored?.headers ?? "";
        const bccText = headerValueFromText(headers, "bcc");
        const bcc = bccText
          ? parseAddressList(bccText).map((person) => person.address)
          : [];
        let html = stored?.html ?? "";
        const attachments: OutgoingAttachment[] = [];
        for (const attachment of listAttachments(messageId)) {
          if (!attachment.local_path || !existsSync(attachment.local_path)) continue;
          const bytes = await Bun.file(attachment.local_path).arrayBuffer();
          const dataBase64 = Buffer.from(bytes).toString("base64");
          const contentId = (attachment.content_id ?? "").replace(/^<|>$/g, "");
          if (attachment.is_inline && contentId && html) {
            // The composer edits data URLs; sent drafts store CID references.
            const safeId = contentId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            html = html.replace(
              new RegExp(`cid:${safeId}`, "gi"),
              `data:${attachment.mime_type};base64,${dataBase64}`,
            );
            continue;
          }
          attachments.push({
            filename: attachment.filename,
            mimeType: attachment.mime_type,
            size: attachment.size,
            dataBase64,
          });
        }
        const content: DraftContent = {
          messageId,
          threadId: row.thread_id,
          accountId: row.account_id,
          draftId: null,
          to: parseAddressList(safeJson(row.to_json)).map((person) => person.address),
          cc: parseAddressList(safeJson(row.cc_json)).map((person) => person.address),
          bcc,
          subject: row.subject === NO_SUBJECT_SENTINEL ? "" : row.subject,
          html,
          text: stored?.text ?? "",
          attachments,
          inReplyTo: row.in_reply_to,
          references: safeStringArray(row.references_json),
        };
        return json(content, 200, cors);
      }

      // Replying needs the Reply-To header even for mail stored before it was
      // kept. A message the server cannot be asked about falls back to From.
      const replyToMatch = pathname.match(/^\/api\/messages\/(\d+)\/reply-to$/);
      if (replyToMatch && method === "GET") {
        const messageId = Number(replyToMatch[1]);
        const row = getMessageRow(messageId);
        if (!row) return fail("message.not_found", 404, cors);
        const stored = safeJson(row.reply_to_json);
        if (stored.length || row.reply_to_checked) {
          return json({ replyTo: stored }, 200, cors);
        }
        try {
          const replyTo = await manager.replyTo(row.account_id, messageId);
          return json({ replyTo }, 200, cors);
        } catch (error) {
          log("api", `reply-to lookup failed: ${errorMessage(error)}`);
          return json({ replyTo: [] }, 200, cors);
        }
      }

      const flagsMatch = pathname.match(/^\/api\/messages\/(\d+)\/flags$/);
      if (flagsMatch && method === "POST") {
        const messageId = Number(flagsMatch[1]);
        const row = getMessageRow(messageId);
        if (!row) return fail("message.not_found", 404, cors);
        const patch = (await request.json()) as FlagPatch;
        await manager.setFlags(row.account_id, messageId, patch);
        return json({ ok: true }, 200, cors);
      }

      const imagesMatch = pathname.match(/^\/api\/messages\/(\d+)\/images$/);
      if (imagesMatch && method === "POST") {
        const messageId = Number(imagesMatch[1]);
        const row = getMessageRow(messageId);
        if (!row) return fail("message.not_found", 404, cors);
        const body = (await request.json()) as { show?: boolean };
        setMessageShowImages(messageId, Boolean(body.show));
        return json({ ok: true }, 200, cors);
      }

      const deleteMatch = pathname.match(/^\/api\/messages\/(\d+)\/delete$/);
      if (deleteMatch && method === "POST") {
        const messageId = Number(deleteMatch[1]);
        const row = getMessageRow(messageId);
        if (!row) return fail("message.not_found", 404, cors);
        await manager.deleteMessage(row.account_id, messageId);
        return json({ ok: true }, 200, cors);
      }

      const messageMoveMatch = pathname.match(/^\/api\/messages\/(\d+)\/move$/);
      if (messageMoveMatch && method === "POST") {
        const messageId = Number(messageMoveMatch[1]);
        const row = getMessageRow(messageId);
        if (!row) return fail("message.not_found", 404, cors);
        const body = (await request.json().catch(() => null)) as { target?: unknown } | null;
        const target = typeof body?.target === "string" ? body.target.trim() : "";
        if (!target) return fail("mailbox.target_required", 400, cors);
        const result = await manager.moveMessage(row.account_id, messageId, target);
        return json({ ok: true, ...result }, 200, cors);
      }

      const discardDraftMatch = pathname.match(/^\/api\/messages\/(\d+)\/discard-draft$/);
      if (discardDraftMatch && method === "POST") {
        const messageId = Number(discardDraftMatch[1]);
        const row = getMessageRow(messageId);
        if (!row) return fail("draft.not_found", 404, cors);
        if (!row.is_draft && row.role !== "drafts") {
          return fail("draft.not_a_draft", 400, cors);
        }
        const account = getAccountRow(row.account_id);
        if (!account || account.disabled) {
          // Disabled demo/local accounts never reconnect; remove the indexed
          // draft directly instead of requiring an IMAP connection.
          deleteMessageRow(row.id);
          deleteFromIndex(row.id);
          deleteDraftsByServerMessageId(row.id);
          recomputeThread(row.thread_id);
          broadcast({ type: "thread", accountId: row.account_id, threadId: row.thread_id });
        } else {
          await manager.deleteDraftMessage(row.account_id, messageId);
        }
        return json({ ok: true }, 200, cors);
      }

      // ------------------------------------------------------- attachments
      const attachmentMatch = pathname.match(/^\/api\/attachments\/(\d+)$/);
      if (attachmentMatch && method === "GET") {
        const attachment = getAttachment(Number(attachmentMatch[1]));
        if (!attachment) return fail("attachment.not_found", 404, cors);
        let localPath = attachment.local_path;
        if (!localPath || !existsSync(localPath)) {
          // A prefetched body comes without its files, so this one part is
          // downloaded now instead of the whole message having been fetched.
          const row = getMessageRow(attachment.message_id);
          if (!row) return fail("attachment.not_found", 404, cors);
          try {
            localPath = await manager.downloadAttachment(row.account_id, row.id, attachment.id);
          } catch (error) {
            return failFromError(error, cors, 502);
          }
        }
        const file = Bun.file(localPath);
        // `inline` is what the reader uses for `cid:` images inside a body.
        // It is only ever loaded through an <img>, and nosniff keeps a part
        // that claims to be HTML from being rendered as a page.
        const inline = url.searchParams.get("inline") === "1";
        return new Response(file, {
          headers: {
            ...cors,
            "content-type": attachment.mime_type || "application/octet-stream",
            "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(attachment.filename)}`,
            "x-content-type-options": "nosniff",
            "cache-control": inline ? "private, max-age=86400" : "no-store",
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
        const existing = getDraft(id);
        const accountId =
          typeof body.accountId === "string" && body.accountId
            ? body.accountId
            : null;
        const account = accountId ? getAccountRow(accountId) : null;
        // The composer keeps explicit attachments on every save now, but keep
        // the old partial-payload behaviour for API compatibility.
        let attachments: OutgoingAttachment[];
        try {
          if (Object.prototype.hasOwnProperty.call(body, "attachments")) {
            attachments = normalizeOutgoingAttachments(body.attachments);
          } else {
            attachments = existing ? storedAttachments(existing.attachments_json) : [];
          }
        } catch (error) {
          return failFromError(error, cors, 400);
        }
        const html = typeof body.html === "string" ? body.html.slice(0, 30 * 1024 * 1024) : "";
        const text =
          typeof body.text === "string"
            ? body.text.slice(0, 5 * 1024 * 1024)
            : typeof body.body === "string"
              ? body.body.slice(0, 5 * 1024 * 1024)
              : "";
        const to = stringList(body.to).slice(0, 100);
        const cc = stringList(body.cc).slice(0, 100);
        const bcc = stringList(body.bcc).slice(0, 100);
        const subject = typeof body.subject === "string" ? body.subject.slice(0, 4000) : "";
        const inReplyTo =
          typeof body.inReplyTo === "string" ? body.inReplyTo.slice(0, 2000) : null;
        const references = stringList(body.references).slice(0, 200);
        const requestedPrevious =
          typeof body.previousMessageId === "number" ? body.previousMessageId : null;
        const requestedRow = requestedPrevious ? getMessageRow(requestedPrevious) : null;
        const linkedRow = existing?.server_message_id
          ? getMessageRow(existing.server_message_id)
          : null;
        const previous =
          (requestedRow && account && requestedRow.account_id === account.id
            ? requestedRow
            : null) ??
          (linkedRow && account && linkedRow.account_id === account.id ? linkedRow : null);
        // Keep one Message-ID for the lifetime of a draft. IMAP has no
        // in-place update, so the same id is what lets a later save replace
        // the earlier server copy instead of creating a second draft.
        const messageId =
          existing?.message_id ??
          previous?.message_id ??
          makeDraftMessageId(account?.email ?? "bunmail.local");
        // The composer stores bare addresses. When a draft is reopened and
        // saved, keep the recipient display names already known locally so
        // the Drafts list does not degrade to "1352282621@qq.com".
        const previousTo = previous
          ? parseAddressList(safeJson(previous.to_json))
          : [];
        const previousCc = previous
          ? parseAddressList(safeJson(previous.cc_json))
          : [];
        const withName = (
          addresses: string[],
          known: typeof previousTo,
        ): Array<{ name?: string; address: string }> =>
          addresses.map((address) => {
            const name = known.find(
              (person) => person.address.toLowerCase() === address.toLowerCase(),
            )?.name;
            return name ? { name, address } : { address };
          });
        const toPeople = withName(to, previousTo);
        const ccPeople = withName(cc, previousCc);

        saveDraftRow({
          id,
          accountId,
          to,
          cc,
          bcc,
          subject,
          text,
          html,
          attachments,
          inReplyTo,
          references,
          messageId,
          serverMessageId: previous?.id ?? null,
        });
        // Keep a single local working copy for a server draft; opening the
        // same draft in a new compose window must update the existing row
        // rather than accumulating one row per session.
        updateDraftServerLink(id, messageId, previous?.id ?? null);

        let result: SaveDraftResult = {
          ok: true,
          id,
          serverMessageId: previous?.id ?? null,
          synced: false,
        };
        // Without an IMAP round-trip the indexed copy is still the old one;
        // reflect the just-saved content so the Drafts list and reader do not
        // keep showing stale text until the next sync.
        const updateLocalPreview = () => {
          if (!previous) return;
          const now = new Date().toISOString();
          updateDraftMessageSummary(previous.id, {
            subject: subject || NO_SUBJECT_SENTINEL,
            to: toPeople,
            cc: ccPeople,
            snippet: makeSnippet(text, html),
            date: now,
          });
          saveMessageBody(previous.id, {
            html: html || null,
            text: text || null,
            headers: [
              `Message-ID: ${messageId}`,
              `Subject: ${subject}`,
              `To: ${to.join(", ")}`,
              ...(cc.length ? [`Cc: ${cc.join(", ")}`] : []),
              ...(bcc.length ? [`Bcc: ${bcc.join(", ")}`] : []),
            ].join("\n"),
          });
          indexMessage(previous.id);
          recomputeThread(previous.thread_id);
          broadcast({
            type: "thread",
            accountId: previous.account_id,
            threadId: previous.thread_id,
          });
        };
        if (!account) {
          updateLocalPreview();
          result.warning = { code: "draft.saved_locally" };
          return json(result, 200, cors);
        }
        if (!manager.isRunning(account.id)) {
          updateLocalPreview();
          result.warning = { code: "draft.account_offline" };
          return json(result, 200, cors);
        }

        const from = {
          name: senderNameFor(account),
          address: account.email,
        };
        try {
          const built = buildMessage({
            from,
            to,
            cc,
            bcc,
            subject,
            html,
            text,
            attachments,
            inReplyTo,
            references,
            messageId,
            draft: true,
          });
          const saved = await manager.saveDraft(account.id, {
            raw: built.raw,
            messageId,
            subject: built.subject,
            text,
            html,
            from,
            to,
            cc,
            toPeople,
            ccPeople,
            inReplyTo,
            references,
            previousMessageId: previous?.id ?? null,
            date: new Date(),
          });
          updateDraftServerLink(id, messageId, saved.messageId);
          result = {
            ok: true,
            id,
            serverMessageId: saved.messageId,
            synced: true,
            warning: saved.warning,
          };
        } catch (error) {
          updateLocalPreview();
          result.warning = {
            code: "draft.sync_failed",
            params: { detail: errorMessage(error) },
          };
          log("draft", `${account.email} save failed: ${errorMessage(error)}`);
        }
        return json(result, 200, cors);
      }

      const draftMatch = pathname.match(/^\/api\/drafts\/([^/]+)$/);
      if (draftMatch && method === "GET") {
        const row = getDraft(decodeURIComponent(draftMatch[1]));
        if (!row) return fail("draft.not_found", 404, cors);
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
        if (!account) return fail("accounts.not_found", 404, cors);

        const to = parseRecipientList(body.to as unknown as string | string[]);
        const cc = parseRecipientList(body.cc as unknown as string | string[]);
        const bcc = parseRecipientList(body.bcc as unknown as string | string[]);
        const invalid = [...to.invalid, ...cc.invalid, ...bcc.invalid];
        if (invalid.length) {
          return fail("send.recipient_invalid", 400, cors, {
            addresses: invalid.slice(0, 3).join(", "),
          });
        }
        if (!to.valid.length && !cc.valid.length && !bcc.valid.length) {
          return fail("send.recipient_required", 400, cors);
        }

        let attachments: OutgoingAttachment[];
        try {
          attachments = normalizeOutgoingAttachments(body.attachments);
        } catch (error) {
          return failFromError(error, cors, 400);
        }

        const html = typeof body.html === "string" ? body.html : "";
        const text = typeof body.text === "string" ? body.text : "";
        if (Buffer.byteLength(html, "utf8") > 30 * 1024 * 1024) {
          return fail("send.body_too_large", 413, cors);
        }

        const subject = typeof body.subject === "string" ? body.subject : "";
        const references = stringList(body.references).slice(0, 200);
        const provider = account.provider as ProviderId;
        const servers = resolveAccountServers(account);
        let password: string | null = null;
        let accessToken: string | null = null;
        if (isOAuthProvider(provider)) {
          try {
            accessToken = await getMicrosoftAccessToken(account.email);
          } catch (error) {
            return failFromError(error, cors, 400);
          }
        } else {
          try {
            password = await getPassword(account.email);
          } catch (error) {
            return failFromError(error, cors, 400);
          }
        }

        let built: ReturnType<typeof buildMessage>;
        try {
          built = buildMessage({
            from: {
              name: senderNameFor(account),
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
          return failFromError(error, cors, 400);
        }

        try {
          await sendSmtp({
            host: servers.smtpHost,
            port: servers.smtpPort,
            secure: servers.smtpSecure,
            starttls: servers.smtpStartTLS,
            auth: accessToken
              ? { user: servers.smtpUser || account.email, accessToken }
              : { user: servers.smtpUser || account.email, pass: password ?? "" },
            envelopeFrom: account.email,
            recipients: built.envelope,
            message: built.raw,
          });
        } catch (error) {
          log("smtp", `${account.email} send failed: ${errorMessage(error)}`);
          if (error instanceof SmtpError) return failFromError(error, cors, 502);
          return fail("send.failed", 502, cors, { detail: errorMessage(error) });
        }

        let sentMailbox: string | null = null;
        let warning: Notice | undefined;
        try {
          const appended = await manager.appendSent(account.id, built.raw);
          sentMailbox = appended.path;
        } catch (error) {
          warning = {
            code: "send.sent_copy_failed",
            params: { detail: errorMessage(error) },
          };
          log("smtp", `${account.email} append sent failed: ${errorMessage(error)}`);
        }

        // The sent copy now lives in Sent; remove both the local working
        // draft and the copy in the Drafts folder so it cannot be reopened.
        const draftsToRemove = new Set<number>();
        if (typeof body.draftId === "string" && body.draftId) {
          const localDraft = getDraft(body.draftId);
          if (localDraft?.server_message_id) {
            draftsToRemove.add(localDraft.server_message_id);
          }
          deleteDraft(body.draftId);
        }
        if (typeof body.draftMessageId === "number" && body.draftMessageId > 0) {
          draftsToRemove.add(body.draftMessageId);
        }
        for (const draftMessageId of draftsToRemove) {
          const draftRow = getMessageRow(draftMessageId);
          if (
            !draftRow ||
            draftRow.account_id !== account.id ||
            (!draftRow.is_draft && draftRow.role !== "drafts")
          ) {
            continue;
          }
          try {
            await manager.deleteDraftMessage(account.id, draftMessageId);
          } catch (error) {
            // The result carries one warning: a missing Sent copy is the one
            // the user has to know about, so a second failure is only logged.
            if (!warning) {
              warning = {
                code: "send.draft_delete_failed",
                params: { detail: errorMessage(error) },
              };
            }
            log("smtp", `${account.email} delete sent draft failed: ${errorMessage(error)}`);
          }
        }
        // Replying marks the original answered on the server. The message is
        // already sent at this point, so a failure here is only logged.
        if (typeof body.inReplyTo === "string" && body.inReplyTo) {
          const original = getMessageByMessageId(account.id, body.inReplyTo);
          if (original) {
            try {
              await manager.setAnswered(account.id, original.id);
            } catch (error) {
              log("imap", `${account.email} mark answered failed: ${errorMessage(error)}`);
            }
          }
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
        if (!body.accountId) return fail("request.account_id_required", 400, cors);
        // A refresh the user asked for also catches up on flags and expunges.
        const result = await manager.syncMailbox(body.accountId, body.mailbox || "INBOX", {
          reconcile: true,
        });
        broadcast({ type: "mail", accountId: body.accountId });
        return json(result, 200, cors);
      }

      return fail("request.not_found", 404, cors);
    } catch (error) {
      const message = errorMessage(error);
      console.error("[api]", request.method, pathname, message);
      return failFromError(error, cors, 500);
    }
  }

  const server = Bun.serve({
    hostname: HOST,
    port: PORT,
    // SSE is a long-lived response with no body traffic between events; the
    // default idle timeout would close it every few seconds and real-time
    // updates (draft saves, new mail) would only arrive by luck.
    idleTimeout: 0,
    fetch: handler,
  });

  // One sweep per interval is enough: the tiers are measured in minutes.
  const idleTimer = setInterval(() => {
    try {
      idleSweep();
    } catch (error) {
      log("idle", `sweep failed: ${errorMessage(error)}`);
    }
  }, Math.max(1_000, IDLE_SWEEP_INTERVAL_MS));

  return {
    server,
    broadcast,
    stop: () => {
      clearInterval(idleTimer);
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
// Proxied remote images are cached in memory. A byte budget (instead of a
// fixed entry count) keeps an image-heavy email — or a long session — from
// pinning hundreds of megabytes: entries are roughly counted once each, but
// a photo can be several MB.
const IMAGE_CACHE_BYTES = 24 * 1024 * 1024;
const IMAGE_CACHE_MAX_ENTRY_BYTES = 2 * 1024 * 1024;

interface CachedImage {
  data: Uint8Array;
  type: string;
}

const imageCache = new ByteLruCache<CachedImage>({
  maxEntries: 240,
  maxBytes: IMAGE_CACHE_BYTES,
  maxEntryBytes: IMAGE_CACHE_MAX_ENTRY_BYTES,
  sizeOf: (image) => image.data.byteLength,
});

/**
 * Coalesces concurrent loads of the same URL. One newsletter can reference the
 * same logo a dozen times; without this every view would fetch, buffer and
 * decode it again in parallel (and race to fill the cache).
 */
function singleFlight<T>(pending: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  const running = pending.get(key);
  if (running) return running;
  const promise = load().finally(() => pending.delete(key));
  pending.set(key, promise);
  return promise;
}

const imageLoads = new Map<string, Promise<CachedImage>>();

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
  maxBytes = MAX_IMAGE_BYTES,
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
      maxBytes,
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
  if (length > maxBytes) throw new Error("image too large");

  const data = new Uint8Array(await response.arrayBuffer());
  if (data.byteLength > maxBytes) throw new Error("image too large");

  const result = { data, type };
  imageCache.set(rawUrl, result);
  return result;
}

const AVATAR_CACHE_LIMIT = 200;
// Avatars render at 27px; 256 KB is already generous for a favicon, and the
// byte budget bounds the many whole-origin icons a long mailbox can collect.
const AVATAR_MAX_BYTES = 256 * 1024;
const AVATAR_CACHE_BYTES = 4 * 1024 * 1024;
const EMPTY_AVATAR_BYTES = 128;

interface CachedAvatar {
  data: Uint8Array;
  type: string;
}

// A `null` value is a negative cache entry (no favicon for that domain).
const avatarCache = new ByteLruCache<CachedAvatar | null>({
  maxEntries: AVATAR_CACHE_LIMIT,
  maxBytes: AVATAR_CACHE_BYTES,
  maxEntryBytes: AVATAR_MAX_BYTES,
  sizeOf: (avatar) => (avatar ? avatar.data.byteLength : EMPTY_AVATAR_BYTES),
});

const avatarLoads = new Map<string, Promise<CachedAvatar | null>>();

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
): Promise<CachedAvatar | null> {
  if (avatarCache.has(domain)) return avatarCache.get(domain) ?? null;
  return singleFlight(avatarLoads, domain, () => fetchAvatar(domain));
}

async function fetchAvatar(domain: string): Promise<CachedAvatar | null> {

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
      const image = await loadRemoteImage(candidate, 0, 4_000, AVATAR_MAX_BYTES);
      avatarCache.set(domain, image);
      return image;
    } catch {
      // try the next candidate; a missing favicon is normal
    }
  }

  avatarCache.set(domain, null);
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
    // The list endpoint only needs the summary; skip the potentially
    // multi-megabyte HTML/attachment payloads there.
    html: includeContent ? row.html : "",
    text: includeContent ? row.body : "",
    attachments: includeContent
      ? attachments
      : attachments.map((attachment) => ({ ...attachment, dataBase64: "" })),
    inReplyTo: row.in_reply_to,
    references: safeStringArray(row.references_json),
    updatedAt: row.updated_at,
    serverMessageId: row.server_message_id,
  };
}

function makeDraftMessageId(email: string): string {
  const domain =
    (email.split("@")[1] ?? "bunmail.local").replace(/[^A-Za-z0-9.-]/g, "") ||
    "bunmail.local";
  return `<draft.${Date.now().toString(36)}.${crypto.randomUUID()}@${domain}>`;
}

/** Find one header value in the stored (unfolded) header block. */
function headerValueFromText(headers: string, name: string): string {
  const target = name.toLowerCase();
  const unfolded = headers.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    if (line.slice(0, colon).trim().toLowerCase() === target) {
      return line.slice(colon + 1).trim();
    }
  }
  return "";
}

function normalizeOutgoingAttachments(input: unknown): OutgoingAttachment[] {
  if (input == null) return [];
  if (!Array.isArray(input)) throw new AppError("attachment.invalid");
  if (input.length > 20) throw new AppError("attachment.too_many", { max: 20 });
  let total = 0;
  const out: OutgoingAttachment[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") throw new AppError("attachment.invalid");
    const row = item as Record<string, unknown>;
    const data = String(row.dataBase64 ?? "")
      .replace(/^data:[^;]+;base64,/, "")
      .replace(/\s+/g, "");
    if (!data) throw new AppError("attachment.empty");
    if (data.length > 28 * 1024 * 1024) {
      throw new AppError("attachment.single_too_large", { max: 20 });
    }
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
      throw new AppError("attachment.encoding_invalid");
    }
    const bytes = Buffer.from(data, "base64");
    if (bytes.byteLength > 20 * 1024 * 1024) {
      throw new AppError("attachment.single_too_large", { max: 20 });
    }
    total += bytes.byteLength;
    if (total > 25 * 1024 * 1024) {
      throw new AppError("attachment.total_too_large", { max: 25 });
    }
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
/**
 * Drafts used to live only in SQLite, with a "last draft" banner as their
 * only entry point. The banner is gone now, so upload any unsynced local
 * draft once the account connections are up: from then on it is a normal
 * draft in the Drafts folder and can be reopened from the reader.
 */
async function syncPendingDrafts(manager: AccountManager, delay = 4_000): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, delay));
  for (const row of listUnsyncedDrafts()) {
    if (!row.account_id) continue;
    // A save from the composer may still be uploading this row; let that
    // request own it instead of appending a second copy.
    const updated = Date.parse(row.updated_at);
    if (Number.isFinite(updated) && Date.now() - updated < 5_000) continue;
    const account = getAccountRow(row.account_id);
    if (!account || account.disabled || !manager.isRunning(account.id)) continue;
    try {
      const messageId = row.message_id ?? makeDraftMessageId(account.email);
      const attachments = storedAttachments(row.attachments_json);
      const built = buildMessage({
        from: { name: senderNameFor(account), address: account.email },
        to: safeStringArray(row.to_json),
        cc: safeStringArray(row.cc_json),
        bcc: safeStringArray(row.bcc_json),
        subject: row.subject,
        html: row.html,
        text: row.body,
        attachments,
        inReplyTo: row.in_reply_to,
        references: safeStringArray(row.references_json),
        messageId,
        draft: true,
      });
      const saved = await manager.saveDraft(account.id, {
        raw: built.raw,
        messageId,
        subject: built.subject,
        text: row.body,
        html: row.html,
        from: { name: senderNameFor(account), address: account.email },
        to: safeStringArray(row.to_json),
        cc: safeStringArray(row.cc_json),
        inReplyTo: row.in_reply_to,
        references: safeStringArray(row.references_json),
        previousMessageId: null,
        date: new Date(),
      });
      updateDraftServerLink(row.id, messageId, saved.messageId);
      log("draft", `${account.email} migrated a local draft to the server`);
    } catch (error) {
      log("draft", `${account.email} migrate local draft failed: ${errorMessage(error)}`);
    }
  }
}

// ------------------------------------------------------------------ boot

if (import.meta.main) {
  mkdirSync(ATTACHMENTS_DIR, { recursive: true });
  initDb();
  try {
    refreshStoredOtpCodes();
  } catch (error) {
    // A rules refresh is an upgrade, never a startup requirement.
    log("otp", `rules refresh skipped: ${errorMessage(error)}`);
  }
  // The shell shows the Dock badge from the first moment, if it is enabled.
  refreshDockBadge();

  let broadcastFn: (event: Record<string, unknown>) => void = () => {};
  const manager = new AccountManager((event) => broadcastFn(event));
  const updates = new UpdateManager({
    currentVersion: RUNTIME_APP_VERSION,
    appBundlePath: APP_BUNDLE_PATH,
    feedUrl: UPDATE_FEED_URL,
    downloadDir: UPDATE_DOWNLOAD_DIR,
    autoCheck: UPDATE_AUTO_CHECK,
    intervalMs: UPDATE_CHECK_INTERVAL_MS,
    startupDelayMs: UPDATE_STARTUP_DELAY_MS,
    verifyDownloads: UPDATE_VERIFY_DOWNLOAD,
    onSnapshot: (snapshot) => broadcastFn({ type: "update", update: snapshot }),
  });
  const handle = startServer(manager, updates);
  broadcastFn = handle.broadcast;

  manager.startAll(listAccountRows());
  void syncPendingDrafts(manager);
  updates.start();

  log("server", `${APP_NAME} API listening on http://${HOST}:${PORT}`);
  log("server", `data dir: ${ATTACHMENTS_DIR}`);

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log("server", "shutting down");
    for (const account of listAccountRows()) manager.stop(account.id);
    updates.stop();
    handle.stop();
    closeDb();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
