import { ImapFlow } from "imapflow";
import type { ImapFlowOptions } from "imapflow";
import { existsSync } from "node:fs";
import type { ProviderId, ServerSettings, SyncStatus } from "../../shared/types.ts";
import {
  APP_VERSION,
  BACKGROUND_SYNC,
  IDLE_DELAY_MS,
  IDLE_ENABLED,
  INITIAL_HEADER_LIMIT,
  MAX_IDLE_MS,
  POLL_INTERVAL_MS,
  PREFETCH_LIMIT,
  SECONDARY_HEADER_LIMIT,
} from "../config.ts";
import {
  deleteDraftsByServerMessageId,
  deleteFromIndex,
  deleteMessageRow,
  getAttachment,
  getMailboxState,
  getMessageBody,
  getMessageByUid,
  getMessageRow,
  indexMessage,
  listInboxMessagesWithoutBody,
  listMailboxRows,
  listMessagesAfterId,
  listMessagesByThread,
  listUnreadMessageRows,
  markMessagesRead,
  maxMessageId,
  recomputeThread,
  replaceMailboxes,
  setMessageStructure,
  updateMessageFlags,
  updateMessageSnippet,
  type AccountRow,
  type MessageRow,
} from "../db/repo.ts";
import { getPassword } from "../auth/keychain.ts";
import {
  getMicrosoftAccessToken,
  MicrosoftOAuthError,
  MicrosoftReauthRequiredError,
} from "../auth/microsoft.ts";
import {
  fetchAndStoreBody,
  fetchPreview,
  ingestMessage,
  mailboxRole,
  syncMailbox,
  toMailboxDescriptors,
} from "./sync.ts";
import {
  isOAuthProvider,
  resolveAccountServers,
  resolveServers,
} from "./providers.ts";
import {
  fetchAttachmentPart,
  fetchStructure,
  fetchTextBody,
  storeAttachmentPart,
  storeTextBody,
} from "./prefetch.ts";
import { attachmentParts } from "./structure.ts";
import { errorMessage, log, makeSnippet, sleep, withTimeout } from "../util.ts";
import { notifyNewMail } from "../notifications.ts";

export type EventSink = (event: Record<string, unknown>) => void;

/**
 * UIDs per UID STORE command in "mark all read". RFC 3501 caps a command line
 * at 1000 octets, and a UID list spends about seven per entry, so a hundred
 * keeps every batch inside the limit even for seven-digit UIDs.
 */
const UID_STORE_BATCH = 100;

export interface FlagPatch {
  isUnread?: boolean;
  isStarred?: boolean;
}

export interface SaveServerDraftInput {
  /** Raw RFC 5322 message built with `buildMessage({ draft: true })`. */
  raw: string;
  /** Stable Message-ID reused when the same draft is saved again. */
  messageId: string;
  subject: string;
  text: string;
  html: string;
  from: { name?: string; address: string };
  to: string[];
  cc: string[];
  /** Recipient display names recovered from the previous draft copy. */
  toPeople?: Array<{ name?: string; address: string }>;
  ccPeople?: Array<{ name?: string; address: string }>;
  inReplyTo: string | null;
  references: string[];
  /** Local row of the previous server copy; replaced after the new append. */
  previousMessageId?: number | null;
  date?: Date;
}

export interface SaveServerDraftResult {
  messageId: number;
  threadId: number;
  warning?: string;
}

export interface ImapCredentials {
  user: string;
  pass?: string;
  accessToken?: string;
}

export function imapOptions(
  servers: ServerSettings,
  credentials: ImapCredentials,
  override?: Partial<ImapFlowOptions>,
) {
  const auth = credentials.accessToken
    ? { user: credentials.user, accessToken: credentials.accessToken }
    : { user: credentials.user, pass: credentials.pass ?? "" };
  return {
    host: servers.imapHost,
    port: servers.imapPort,
    secure: servers.imapSecure,
    ...(servers.imapSecure ? {} : { doSTARTTLS: servers.imapStartTLS }),
    auth,
    logger: false as const,
    clientInfo: {
      name: "Bun Mail",
      version: APP_VERSION,
      vendor: "bun-mail",
    },
    tls: { rejectUnauthorized: true },
    socketTimeout: 120_000,
    greetingTimeout: 20_000,
    // imapflow runs IDLE whenever the connection is free. New-mail and flag
    // events below then trigger an immediate incremental sync, so polling is
    // only a safety net.
    disableAutoIdle: !IDLE_ENABLED,
    autoIdleDelay: IDLE_DELAY_MS,
    maxIdleTime: MAX_IDLE_MS,
    missingIdleCommand: "NOOP" as const,
    ...override,
  } as ImapFlowOptions;
}

export async function testImapConnection(input: {
  email: string;
  provider: ProviderId;
  password?: string;
  accessToken?: string;
  servers?: ServerSettings;
}): Promise<number> {
  const servers = input.servers ?? resolveServers(input.provider, input.email);
  const credentials: ImapCredentials = {
    user: servers.imapUser || input.email,
    pass: input.password,
    accessToken: input.accessToken,
  };
  const client = new ImapFlow(imapOptions(servers, credentials));
  try {
    await withTimeout(client.connect(), 20_000, "连接超时，请检查网络或邮箱设置");
    const list = await client.list();
    return list.length;
  } catch (error) {
    const message = errorMessage(error);
    const authFailed = Boolean((error as { authenticationFailed?: boolean })?.authenticationFailed);
    if (authFailed || /auth|login|credential|invalid|password/i.test(message)) {
      if (input.accessToken) {
        throw new Error("Microsoft 登录没有通过邮件服务器验证，请重新登录后再试");
      }
      throw new Error("认证失败：请检查邮箱地址，以及应用专用密码/授权码是否有效");
    }
    throw error;
  } finally {
    await client.logout().catch(() => {});
  }
}

export class AccountRuntime {
  client: ImapFlow | null = null;
  status: SyncStatus = { state: "connecting" };

  private stopped = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private idleSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private retries = 0;
  private chain: Promise<unknown> = Promise.resolve();
  /** User actions waiting for, or holding, the queue. */
  private userWaiting = 0;
  /** Body prefetch runs one after another behind every waiting user action. */
  private backgroundChain: Promise<unknown> = Promise.resolve();
  private initialSyncDone = false;
  private backgroundSyncStarted = false;
  /** Set while a bulk flag change stores \Seen for many UIDs at once. */
  private bulkFlagging = false;

  constructor(
    public account: AccountRow,
    private emit: EventSink,
    private connectionOverride?: Partial<ImapFlowOptions>,
    private passwordOverride?: string,
  ) {}

  start(): void {
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.idleSyncTimer) clearTimeout(this.idleSyncTimer);
    this.pollTimer = null;
    this.retryTimer = null;
    this.idleSyncTimer = null;
    this.initialSyncDone = false;
    const client = this.client;
    this.client = null;
    void client?.logout().catch(() => {});
    this.setStatus({ state: "offline", message: undefined, mode: undefined });
  }

  private setStatus(patch: Partial<SyncStatus>): void {
    this.status = { ...this.status, ...patch };
    this.emit({ type: "status", accountId: this.account.id, status: this.status });
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.initialSyncDone = false;
    this.backgroundSyncStarted = false;
    this.setStatus({
      state: "connecting",
      message: undefined,
      progress: undefined,
      mode: undefined,
    });

    try {
      const servers = resolveAccountServers(this.account);
      const credentials = await this.credentialsFor(servers);
      const client = new ImapFlow(
        imapOptions(servers, credentials, this.connectionOverride),
      );
      this.client = client;

      client.on("error", (error: Error) => {
        log("imap", `${this.account.email}: ${error.message}`);
        if (!this.stopped) {
          this.setStatus({ state: "error", message: error.message });
        }
      });

      client.on("close", () => {
        if (this.stopped) return;
        this.client = null;
        this.stopPolling();
        this.scheduleReconnect();
      });

      await client.connect();
      this.retries = 0;

      const list = await client.list();
      replaceMailboxes(this.account.id, toMailboxDescriptors(list));

      this.setStatus({ state: "syncing", progress: "INBOX" });
      // doSync announces newly stored mail itself, so connecting does not
      // have to repeat the event here.
      await this.doSync("INBOX", INITIAL_HEADER_LIMIT);
      // The newest INBOX messages are the ones opened first, so their body
      // text is fetched ahead of time.
      this.prefetch(
        listInboxMessagesWithoutBody(this.account.id, PREFETCH_LIMIT).map((row) => row.id),
      );

      this.initialSyncDone = true;
      this.attachWatchers(client);

      const hasIdle = IDLE_ENABLED && client.capabilities.has("IDLE");
      this.startPolling(hasIdle);
      this.setStatus({
        state: "idle",
        lastSyncedAt: new Date().toISOString(),
        progress: undefined,
        mode: hasIdle ? "idle" : "polling",
      });

      if (BACKGROUND_SYNC) void this.syncSecondaryFolders();
    } catch (error) {
      const message =
        error instanceof MicrosoftReauthRequiredError
          ? "Microsoft 登录已过期，请重新登录"
          : errorMessage(error);
      log("imap", `${this.account.email} connect failed: ${message}`);
      const authFailed = Boolean(
        (error as { authenticationFailed?: boolean })?.authenticationFailed,
      );
      this.setStatus({
        state:
          error instanceof MicrosoftOAuthError ||
          authFailed ||
          /auth|login|credential|invalid|password|重新登录|配置/i.test(message)
            ? "auth"
            : "error",
        message,
      });
      this.scheduleReconnect();
    }
  }

  private async credentialsFor(
    servers: ReturnType<typeof resolveAccountServers>,
  ): Promise<ImapCredentials> {
    if (isOAuthProvider(this.account.provider as ProviderId)) {
      const accessToken = await getMicrosoftAccessToken(this.account.email);
      return { user: servers.imapUser || this.account.email, accessToken };
    }
    const password = this.passwordOverride ?? (await getPassword(this.account.email));
    return { user: servers.imapUser || this.account.email, pass: password };
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.retryTimer) return;
    const delay = Math.min(60_000, 2_000 * 2 ** this.retries) + Math.random() * 500;
    this.retries += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, delay);
  }

  private startPolling(hasIdle: boolean): void {
    this.stopPolling();
    const interval = hasIdle ? POLL_INTERVAL_MS : 60_000;
    this.pollTimer = setInterval(() => {
      void this.syncMailbox("INBOX").catch((error) => {
        log("imap", `${this.account.email} poll failed: ${errorMessage(error)}`);
      });
    }, interval);
  }

  private attachWatchers(client: ImapFlow): void {
    client.on("exists", (data: { path: string; count: number; prevCount: number }) => {
      if (!this.initialSyncDone || this.stopped) return;
      if (data.path.toUpperCase() !== "INBOX") return;
      // A new message usually arrives right before IDLE is re-entered; a
      // short debounce collapses the burst into one incremental fetch.
      this.scheduleIdleSync(data.count > data.prevCount ? 300 : 100);
    });

    client.on("expunge", (data: { path: string; uid?: number }) => {
      if (!this.initialSyncDone || this.stopped) return;
      this.handleExpunge(client, data);
    });

    client.on(
      "flags",
      (data: { path: string; uid?: number; flags?: Set<string> }) => {
        if (!this.initialSyncDone || this.stopped) return;
        this.handleFlags(client, data);
      },
    );
  }

  private scheduleIdleSync(delayMs: number, path = "INBOX"): void {
    if (this.idleSyncTimer) clearTimeout(this.idleSyncTimer);
    this.idleSyncTimer = setTimeout(() => {
      this.idleSyncTimer = null;
      void this.syncMailbox(path).catch((error) => {
        log("imap", `${this.account.email} idle sync failed: ${errorMessage(error)}`);
      });
    }, delayMs);
  }

  private handleExpunge(
    client: ImapFlow,
    data: { path: string; uid?: number },
  ): void {
    const mailbox = client.mailbox;
    if (!mailbox || mailbox.path !== data.path) return;
    if (typeof data.uid === "number") {
      const row = getMessageByUid(
        this.account.id,
        data.path,
        Number(mailbox.uidValidity),
        data.uid,
      );
      if (row) {
        deleteMessageRow(row.id);
        deleteFromIndex(row.id);
        recomputeThread(row.thread_id);
        this.emit({ type: "thread", accountId: this.account.id, threadId: row.thread_id });
        return;
      }
    }
    this.scheduleIdleSync(150, data.path);
  }

  private handleFlags(
    client: ImapFlow,
    data: { path: string; uid?: number; flags?: Set<string> },
  ): void {
    const mailbox = client.mailbox;
    if (!mailbox || mailbox.path !== data.path) return;
    if (typeof data.uid !== "number" || !data.flags) return;
    // A bulk store makes the server report every flagged message. The local
    // rows are updated once for the whole batch, so the per-message path would
    // only repeat that work and flood the UI with one event per message.
    if (this.bulkFlagging) return;
    const row = getMessageByUid(
      this.account.id,
      data.path,
      Number(mailbox.uidValidity),
      data.uid,
    );
    if (!row) return;
    const isUnread = !data.flags.has("\\Seen");
    const isStarred = data.flags.has("\\Flagged");
    if (Boolean(row.is_unread) === isUnread && Boolean(row.is_starred) === isStarred) {
      return;
    }
    updateMessageFlags(row.id, { isUnread, isStarred });
    recomputeThread(row.thread_id);
    this.emit({
      type: "thread",
      accountId: this.account.id,
      threadId: row.thread_id,
      origin: "flags",
    });
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private enqueue<T>(task: () => Promise<T>, fromUser = true): Promise<T> {
    if (fromUser) this.userWaiting += 1;
    const run = this.chain.then(task, task);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run.finally(() => {
      if (fromUser) this.userWaiting -= 1;
    });
  }

  /**
   * Queues a body prefetch for these messages. Each message takes one turn in
   * the same queue as user actions, and the next one is only queued once no
   * user action is waiting, so opening a message never sits behind a batch.
   */
  prefetch(messageIds: number[]): void {
    const ids = [...new Set(messageIds)].slice(0, PREFETCH_LIMIT);
    if (!ids.length) return;
    const run = async () => {
      for (const id of ids) {
        while (this.userWaiting > 0 && !this.stopped) await sleep(100);
        if (this.stopped) return;
        try {
          await this.enqueue(() => this.prefetchOne(id), false);
        } catch {
          // prefetchOne already logged it; a broken connection ends the batch.
          return;
        }
        await sleep(20);
      }
    };
    this.backgroundChain = this.backgroundChain.then(run, run);
  }

  private async prefetchOne(messageId: number): Promise<void> {
    let row = getMessageRow(messageId);
    if (!row || row.body_state === 1) return;
    // A draft needs its full headers and files to reopen in the composer.
    if (row.is_draft || row.role === "drafts") return;
    const client = this.requireClient();
    const lock = await client.getMailboxLock(row.mailbox_path);
    let body: Awaited<ReturnType<typeof fetchTextBody>>;
    try {
      if (!row.structure_json) {
        // Mail stored before the structure was kept: ask for it once.
        const parts = await fetchStructure(client, row);
        if (!parts) return;
        setMessageStructure(row.id, JSON.stringify(parts), attachmentParts(parts).length > 0);
        recomputeThread(row.thread_id);
        row = getMessageRow(messageId)!;
      }
      body = await fetchTextBody(client, row);
    } catch (error) {
      log("imap", `${this.account.email} body prefetch failed: ${errorMessage(error)}`);
      throw error;
    } finally {
      lock.release();
    }
    await this.reselectInbox(client);
    if (!body) return;
    storeTextBody(row, body);
    this.emit({
      type: "thread",
      accountId: this.account.id,
      threadId: row.thread_id,
      origin: "flags",
    });
  }

  /**
   * Downloads one attachment the message's structure announced and returns
   * its local path. Only that part is fetched, not the whole message.
   */
  downloadAttachment(messageId: number, attachmentId: number): Promise<string> {
    return this.enqueue(async () => {
      const row = getMessageRow(messageId);
      const attachment = getAttachment(attachmentId);
      if (!row || !attachment || attachment.message_id !== messageId) {
        throw new Error("附件不存在");
      }
      if (attachment.local_path && existsSync(attachment.local_path)) {
        return attachment.local_path;
      }
      const client = this.requireClient();
      const lock = await client.getMailboxLock(row.mailbox_path);
      let content: Buffer | null;
      try {
        content = await fetchAttachmentPart(client, row, attachment);
      } finally {
        lock.release();
      }
      await this.reselectInbox(client);
      if (!content) throw new Error("服务器上找不到这个附件");
      return storeAttachmentPart(this.account.id, row, attachment, content);
    });
  }

  /**
   * Keep INBOX selected after touching another folder, otherwise auto-IDLE
   * would watch that folder and new INBOX mail would wait for the poll.
   */
  private async reselectInbox(client: ImapFlow): Promise<void> {
    try {
      if (!client.mailbox || client.mailbox.path.toUpperCase() !== "INBOX") {
        await client.mailboxOpen("INBOX");
      }
    } catch (error) {
      log("imap", `${this.account.email} reselect INBOX failed: ${errorMessage(error)}`);
    }
  }

  private requireClient(): ImapFlow {
    if (!this.client) {
      throw new Error("邮箱连接尚未就绪，请稍后重试或点击重新连接");
    }
    return this.client;
  }

  private async doSync(
    path: string,
    limit: number,
  ): Promise<{ added: number; scanned: number; limitHit: boolean }> {
    const client = this.requireClient();
    this.setStatus({ state: "syncing", progress: path });
    try {
      const role = mailboxRole(path);
      // A banner needs the messages this sync stores, so note where the folder
      // stood. The first sync of a folder (and a rebuild after UIDVALIDITY
      // changed) is a backfill rather than "new mail" and stays silent.
      const previous = getMailboxState(this.account.id, path);
      const serverValidity = client.mailbox ? Number(client.mailbox.uidValidity ?? 0) : 0;
      const announce =
        path.toUpperCase() === "INBOX" &&
        previous !== null &&
        Number(previous.uid_validity) === serverValidity;
      const beforeId = announce ? maxMessageId(this.account.id, path) : 0;
      const result = await syncMailbox(
        { accountId: this.account.id, client, role },
        path,
        { limit },
      );
      await this.reselectInbox(client);
      this.setStatus({
        state: "idle",
        lastSyncedAt: new Date().toISOString(),
        progress: undefined,
        message: undefined,
      });
      // Every sync ends here: the connect, the IDLE push, the poll, the
      // on-demand folder sync and the manual refresh. The UI only reloads the
      // list on a "mail" event, so without this new mail that IDLE or the
      // poll stored would stay invisible until the user refreshes by hand.
      if (result.added > 0) {
        this.emit({ type: "mail", accountId: this.account.id, added: result.added });
        if (announce) {
          const fresh = listMessagesAfterId(this.account.id, path, beforeId, PREFETCH_LIMIT);
          notifyNewMail(fresh.slice(0, 3), result.added);
          // Mail that just arrived is what the user reads next.
          this.prefetch(fresh.map((row) => row.id));
        }
      }
      return result;
    } catch (error) {
      const message = errorMessage(error);
      this.setStatus({ state: "error", message });
      throw error;
    }
  }

  syncMailbox(
    path: string,
    limit: number = INITIAL_HEADER_LIMIT,
  ): Promise<{ added: number; scanned: number; limitHit: boolean }> {
    return this.enqueue(() => this.doSync(path, limit));
  }

  private async syncSecondaryFolders(): Promise<void> {
    if (this.backgroundSyncStarted || this.stopped) return;
    this.backgroundSyncStarted = true;
    try {
      const roles = new Set(["sent", "drafts", "trash", "archive"]);
      const boxes = listMailboxRows(this.account.id).filter((box) =>
        roles.has(box.role),
      );
      for (const box of boxes) {
        if (this.stopped) return;
        try {
          await this.syncMailbox(box.path, SECONDARY_HEADER_LIMIT);
        } catch (error) {
          log(
            "imap",
            `${this.account.email} background sync ${box.path} failed: ${errorMessage(error)}`,
          );
        }
      }
      if (!this.stopped) {
        this.emit({ type: "mail", accountId: this.account.id });
      }
    } finally {
      this.backgroundSyncStarted = false;
    }
  }

  fillPreviews(
    messageIds: number[],
  ): Promise<Array<{ threadId: number; messageId: number; snippet: string }>> {
    return this.enqueue(async () => {
      const client = this.requireClient();
      const rows = messageIds
        .map((id) => getMessageRow(id))
        .filter((row): row is MessageRow => Boolean(row) && !row!.snippet);
      if (!rows.length) return [];

      const groups = new Map<string, MessageRow[]>();
      for (const row of rows) {
        const group = groups.get(row.mailbox_path) ?? [];
        group.push(row);
        groups.set(row.mailbox_path, group);
      }

      const results: Array<{ threadId: number; messageId: number; snippet: string }> = [];
      for (const [path, group] of groups) {
        if (this.stopped) break;
        const lock = await client.getMailboxLock(path);
        try {
          for (const row of group) {
            try {
              const snippet = await fetchPreview(client, row);
              if (!snippet) continue;
              updateMessageSnippet(row.id, snippet);
              indexMessage(row.id);
              results.push({
                threadId: row.thread_id,
                messageId: row.id,
                snippet,
              });
            } catch (error) {
              log(
                "imap",
                `${this.account.email} preview ${row.id} failed: ${errorMessage(error)}`,
              );
            }
          }
        } finally {
          lock.release();
        }
        if (path.toUpperCase() !== "INBOX") await this.reselectInbox(client);
      }

      for (const threadId of new Set(results.map((item) => item.threadId))) {
        recomputeThread(threadId);
      }
      return results;
    });
  }

  loadBody(messageId: number): Promise<{ html: string | null; text: string | null }> {
    return this.enqueue(async () => {
      const row = getMessageRow(messageId);
      if (!row) throw new Error("邮件不存在");
      if (row.body_state === 1) {
        const cached = getMessageBody(row.id);
        if (cached) return cached;
      }
      const client = this.requireClient();
      const lock = await client.getMailboxLock(row.mailbox_path);
      let body: { html: string | null; text: string | null };
      try {
        body = await fetchAndStoreBody(this.account.id, client, row);
      } finally {
        lock.release();
      }
      await this.reselectInbox(client);
      return body;
    });
  }

  setFlags(messageId: number, flags: FlagPatch): Promise<void> {
    return this.enqueue(async () => {
      const row = getMessageRow(messageId);
      if (!row) throw new Error("邮件不存在");
      const client = this.requireClient();
      const lock = await client.getMailboxLock(row.mailbox_path);
      try {
        if (flags.isUnread !== undefined) {
          if (flags.isUnread) {
            await client.messageFlagsRemove(row.uid, ["\\Seen"], { uid: true });
          } else {
            await client.messageFlagsAdd(row.uid, ["\\Seen"], { uid: true });
          }
        }
        if (flags.isStarred !== undefined) {
          if (flags.isStarred) {
            await client.messageFlagsAdd(row.uid, ["\\Flagged"], { uid: true });
          } else {
            await client.messageFlagsRemove(row.uid, ["\\Flagged"], { uid: true });
          }
        }
      } finally {
        lock.release();
      }
      await this.reselectInbox(client);
      updateMessageFlags(row.id, flags);
      recomputeThread(row.thread_id);
      this.emit({
        type: "thread",
        accountId: this.account.id,
        threadId: row.thread_id,
        origin: "flags",
      });
    });
  }

  /**
   * Mark every message in a conversation read/unread.
   *
   * The list rows are threads, so "mark as unread" on a row has to reach the
   * whole conversation rather than only its newest message.
   */
  setThreadFlags(threadId: number, flags: FlagPatch): Promise<void> {
    return this.enqueue(async () => {
      const messages = listMessagesByThread(threadId);
      if (!messages.length) throw new Error("邮件不存在");
      if (messages.some((message) => message.account_id !== this.account.id)) {
        throw new Error("邮件不属于该账号");
      }

      const pending = messages.filter((message) => {
        if (
          flags.isUnread !== undefined &&
          Boolean(message.is_unread) !== flags.isUnread
        ) {
          return true;
        }
        if (
          flags.isStarred !== undefined &&
          Boolean(message.is_starred) !== flags.isStarred
        ) {
          return true;
        }
        return false;
      });
      if (!pending.length) return;

      const client = this.requireClient();
      const groups = new Map<string, MessageRow[]>();
      for (const message of pending) {
        const group = groups.get(message.mailbox_path) ?? [];
        group.push(message);
        groups.set(message.mailbox_path, group);
      }

      for (const [path, rows] of groups) {
        const lock = await client.getMailboxLock(path);
        try {
          for (const row of rows) {
            if (
              flags.isUnread !== undefined &&
              Boolean(row.is_unread) !== flags.isUnread
            ) {
              if (flags.isUnread) {
                await client.messageFlagsRemove(row.uid, ["\\Seen"], { uid: true });
              } else {
                await client.messageFlagsAdd(row.uid, ["\\Seen"], { uid: true });
              }
            }
            if (
              flags.isStarred !== undefined &&
              Boolean(row.is_starred) !== flags.isStarred
            ) {
              if (flags.isStarred) {
                await client.messageFlagsAdd(row.uid, ["\\Flagged"], { uid: true });
              } else {
                await client.messageFlagsRemove(row.uid, ["\\Flagged"], { uid: true });
              }
            }
          }
        } finally {
          lock.release();
        }
      }

      await this.reselectInbox(client);
      for (const row of pending) updateMessageFlags(row.id, flags);
      recomputeThread(threadId);
      this.emit({
        type: "thread",
        accountId: this.account.id,
        threadId,
        origin: "flags",
      });
    });
  }

  /**
   * Mark every unread message of one folder read.
   *
   * The UIDs are stored in batches and the local rows follow batch by batch,
   * so a batch that fails leaves only the untouched remainder unread instead
   * of a folder that disagrees with the server. Returns how many messages
   * changed.
   */
  markMailboxRead(path: string): Promise<number> {
    return this.enqueue(async () => {
      const rows = listUnreadMessageRows(this.account.id, path);
      if (!rows.length) return 0;
      const client = this.requireClient();
      const lock = await client.getMailboxLock(path);
      this.bulkFlagging = true;
      let updated = 0;
      try {
        // A UID identifies a message only inside one UIDVALIDITY generation.
        // After the server rebuilt the folder the cached UIDs can point at
        // other mail, so resync and refuse instead of flagging the wrong one.
        const serverValidity = client.mailbox ? Number(client.mailbox.uidValidity ?? 0) : 0;
        if (rows.some((row) => Number(row.uid_validity) !== serverValidity)) {
          void this.syncMailbox(path).catch(() => {});
          throw new Error("文件夹在服务器上已重建，正在重新同步，请稍后再试");
        }
        for (let i = 0; i < rows.length; i += UID_STORE_BATCH) {
          const batch = rows.slice(i, i + UID_STORE_BATCH);
          // A row without a UID has no server copy to flag; it is still read
          // locally so the folder ends up fully read.
          const uids = batch.map((row) => Number(row.uid)).filter((uid) => uid > 0);
          if (uids.length) {
            // ImapFlow reports a refused store by resolving to false instead of
            // throwing, and `.SILENT` keeps the server from answering with one
            // FETCH per message. Marking the rows read after a refused store
            // would leave the folder read here and unread on the server.
            const stored = await client.messageFlagsAdd(uids, ["\\Seen"], {
              uid: true,
              silent: true,
            });
            if (!stored) throw new Error("服务器没有接受已读标记，请稍后重试");
          }
          updated += markMessagesRead(batch.map((row) => row.id));
        }
      } finally {
        this.bulkFlagging = false;
        lock.release();
      }
      await this.reselectInbox(client);
      if (updated > 0) this.emit({ type: "mail", accountId: this.account.id });
      return updated;
    });
  }

  deleteMessage(messageId: number): Promise<void> {
    return this.enqueue(async () => {
      const row = getMessageRow(messageId);
      if (!row) throw new Error("邮件不存在");
      const client = this.requireClient();
      const trash = listMailboxRows(this.account.id).find((box) => box.role === "trash");
      const lock = await client.getMailboxLock(row.mailbox_path);
      try {
        if (trash) {
          await client.messageMove(row.uid, trash.path, { uid: true });
        } else {
          await client.messageDelete(row.uid, { uid: true });
        }
      } finally {
        lock.release();
      }
      await this.reselectInbox(client);
      deleteMessageRow(row.id);
      deleteFromIndex(row.id);
      recomputeThread(row.thread_id);
      this.emit({ type: "thread", accountId: this.account.id, threadId: row.thread_id });
    });
  }

  /**
   * Delete a whole conversation from the list.
   *
   * Normal messages move to the account's Trash folder so the action stays
   * reversible; drafts and messages that are already in Trash are removed
   * permanently. `options.permanent` skips the move entirely, which is what
   * the "彻底删除" action in the Trash folder uses. `trashed` tells the UI
   * which toast to show when the account has no Trash folder.
   */
  deleteThread(
    threadId: number,
    options?: { permanent?: boolean },
  ): Promise<{ trashed: boolean }> {
    return this.enqueue(async () => {
      const messages = listMessagesByThread(threadId);
      if (!messages.length) throw new Error("邮件不存在");
      if (messages.some((message) => message.account_id !== this.account.id)) {
        throw new Error("邮件不属于该账号");
      }

      const permanently = Boolean(options?.permanent);
      const client = this.requireClient();
      const trash = listMailboxRows(this.account.id).find((box) => box.role === "trash");
      const groups = new Map<string, MessageRow[]>();
      for (const message of messages) {
        const group = groups.get(message.mailbox_path) ?? [];
        group.push(message);
        groups.set(message.mailbox_path, group);
      }

      let trashed = false;
      for (const [path, rows] of groups) {
        const lock = await client.getMailboxLock(path);
        try {
          for (const row of rows) {
            const isDraft = Boolean(row.is_draft) || row.role === "drafts";
            if (isDraft) {
              // A local draft row can outlive its server copy; treat a missing
              // UID as already deleted instead of blocking the conversation.
              const exists = await client.fetchOne(row.uid, { uid: true }, { uid: true });
              if (exists) {
                await client.messageDelete(row.uid, { uid: true });
              }
              continue;
            }
            const inTrash = Boolean(row.is_trash) || row.role === "trash";
            if (!permanently && trash && !inTrash && path !== trash.path) {
              await client.messageMove(row.uid, trash.path, { uid: true });
              trashed = true;
            } else {
              await client.messageDelete(row.uid, { uid: true });
            }
          }
        } finally {
          lock.release();
        }
      }

      await this.reselectInbox(client);
      for (const row of messages) {
        deleteMessageRow(row.id);
        deleteFromIndex(row.id);
        deleteDraftsByServerMessageId(row.id);
      }
      recomputeThread(threadId);
      this.emit({ type: "thread", accountId: this.account.id, threadId });
      return { trashed };
    });
  }

  /**
   * APPEND a draft to the account's Drafts folder and index it locally.
   *
   * IMAP has no in-place update, so saving an already-synced draft appends
   * the new copy first and only then removes the previous UID. Doing it in
   * that order means a failed append never destroys the last good copy.
   */
  saveDraft(input: SaveServerDraftInput): Promise<SaveServerDraftResult> {
    return this.enqueue(async () => {
      const client = this.requireClient();
      const boxes = listMailboxRows(this.account.id);
      const drafts =
        boxes.find((box) => box.role === "drafts") ??
        boxes.find((box) => /(^|[/.])(drafts|草稿|草稿箱)$/i.test(box.path));
      if (!drafts) throw new Error("找不到“草稿箱”文件夹");

      const previous = input.previousMessageId
        ? getMessageRow(input.previousMessageId)
        : null;
      const replace =
        previous &&
        previous.account_id === this.account.id &&
        (previous.is_draft === 1 || previous.role === "drafts")
          ? previous
          : null;

      const draftDate = input.date ?? new Date();
      const flags = new Set(["\\Seen", "\\Draft"]);
      let newId = 0;
      let newThreadId = 0;

      const lock = await client.getMailboxLock(drafts.path);
      try {
        const mailbox = client.mailbox;
        let uidValidity = mailbox ? Number(mailbox.uidValidity ?? 0) : 0;
        const appended = await client.append(
          drafts.path,
          Buffer.from(input.raw, "utf8"),
          [...flags],
          draftDate,
        );
        if (!appended) throw new Error("服务器没有接受草稿");
        if (appended.uidValidity) {
          uidValidity = Number(appended.uidValidity) || uidValidity;
        }
        let uid = appended.uid ? Number(appended.uid) : 0;
        if (!uid) {
          // Servers without UIDPLUS omit APPENDUID. Locate the copy we just
          // added by Message-ID instead of scanning the whole folder.
          const found = await client.search(
            { header: { "message-id": input.messageId } },
            { uid: true },
          );
          if (Array.isArray(found) && found.length) {
            uid = Math.max(...found.map(Number).filter(Number.isFinite));
          }
        }
        if (!uid) {
          throw new Error("草稿已上传，但服务器没有返回 UID，请稍后重新同步草稿箱");
        }
        newId = ingestMessage({
          accountId: this.account.id,
          mailboxPath: drafts.path,
          role: "drafts",
          uidValidity,
          msg: {
            uid,
            size: Buffer.byteLength(input.raw, "utf8"),
            flags,
            internalDate: draftDate,
            envelope: {
              date: draftDate,
              subject: input.subject,
              messageId: input.messageId,
              inReplyTo: input.inReplyTo ?? undefined,
              from: [input.from],
              to: input.toPeople ?? input.to.map((address) => ({ address })),
              cc: input.ccPeople ?? input.cc.map((address) => ({ address })),
            },
          },
        });
        updateMessageSnippet(newId, makeSnippet(input.text, input.html));
        newThreadId = getMessageRow(newId)?.thread_id ?? 0;
      } finally {
        lock.release();
      }

      let warning: string | undefined;
      if (replace && replace.id !== newId) {
        try {
          const previousLock = await client.getMailboxLock(replace.mailbox_path);
          try {
            await client.messageDelete(replace.uid, { uid: true });
          } finally {
            previousLock.release();
          }
        } catch (error) {
          warning = `旧草稿未能从服务器移除：${errorMessage(error)}`;
          log(
            "imap",
            `${this.account.email} delete previous draft failed: ${errorMessage(error)}`,
          );
        }
        // The new copy is already on the server. Keeping a stale local row
        // would show the draft twice, so drop it even if IMAP delete failed.
        deleteMessageRow(replace.id);
        deleteFromIndex(replace.id);
        recomputeThread(replace.thread_id);
      }

      await this.reselectInbox(client);
      if (newThreadId) recomputeThread(newThreadId);
      this.emit({ type: "thread", accountId: this.account.id, threadId: newThreadId });
      return { messageId: newId, threadId: newThreadId, warning };
    });
  }

  /** Permanently remove a draft instead of moving it to Trash. */
  deleteDraftMessage(messageId: number): Promise<void> {
    return this.enqueue(async () => {
      const row = getMessageRow(messageId);
      if (!row) throw new Error("草稿不存在");
      if (row.account_id !== this.account.id) throw new Error("草稿不属于该账号");
      if (!row.is_draft && row.role !== "drafts") throw new Error("这不是草稿");
      const client = this.requireClient();
      const lock = await client.getMailboxLock(row.mailbox_path);
      try {
        // A local row can outlive the server copy (for example after an old
        // save replaced the draft with a new UID). Treat a missing UID as
        // already deleted instead of blocking local cleanup forever.
        const exists = await client.fetchOne(row.uid, { uid: true }, { uid: true });
        if (exists) {
          await client.messageDelete(row.uid, { uid: true });
        }
      } finally {
        lock.release();
      }
      await this.reselectInbox(client);
      deleteMessageRow(row.id);
      deleteFromIndex(row.id);
      deleteDraftsByServerMessageId(row.id);
      recomputeThread(row.thread_id);
      this.emit({ type: "thread", accountId: this.account.id, threadId: row.thread_id });
    });
  }

  /**
   * Save a copy of an SMTP-sent message in the server's Sent folder. Gmail
   * (and most IMAP servers) do not do this automatically for messages sent
   * through SMTP, so the copy has to be APPENDed and then indexed locally.
   */
  appendSent(raw: string): Promise<{ path: string }> {
    return this.enqueue(async () => {
      const client = this.requireClient();
      const boxes = listMailboxRows(this.account.id);
      const sent =
        boxes.find((box) => box.role === "sent") ??
        boxes.find((box) => /(^|[/.])(sent|sent mail|sent messages|sent items|已发送|已发送邮件)$/i.test(box.path));
      if (!sent) {
        throw new Error("找不到“已发送”文件夹");
      }
      await client.append(sent.path, Buffer.from(raw, "utf8"), ["\\Seen"], new Date());
      return { path: sent.path };
    }).then(async ({ path }) => {
      try {
        await this.syncMailbox(path, 20);
      } catch (error) {
        // The copy is on the server; only the local index is stale, so this
        // should not turn a successful send into an error.
        log("imap", `${this.account.email} sync sent folder failed: ${errorMessage(error)}`);
      }
      return { path };
    });
  }
}

export class AccountManager {
  private runtimes = new Map<string, AccountRuntime>();

  constructor(private emit: EventSink) {}

  startAll(accounts: AccountRow[]): void {
    for (const account of accounts) {
      if (!account.disabled) this.start(account);
    }
  }

  start(account: AccountRow): void {
    this.stop(account.id);
    const runtime = new AccountRuntime(account, this.emit);
    this.runtimes.set(account.id, runtime);
    runtime.start();
  }

  stop(accountId: string): void {
    const runtime = this.runtimes.get(accountId);
    runtime?.stop();
    this.runtimes.delete(accountId);
  }

  /**
   * Close every connection. Used by the idle reclaimer when the window has
   * been hidden for a long time: nothing is reading mail, so keeping IDLE
   * sockets (and their TLS buffers) alive only costs memory and power.
   */
  stopAll(): void {
    for (const accountId of [...this.runtimes.keys()]) this.stop(accountId);
  }

  /** Number of accounts with an open connection. */
  get runningCount(): number {
    return this.runtimes.size;
  }

  status(accountId: string): SyncStatus {
    return this.runtimes.get(accountId)?.status ?? { state: "offline" };
  }

  isRunning(accountId: string): boolean {
    return this.runtimes.has(accountId);
  }

  private requireRuntime(accountId: string): AccountRuntime {
    const runtime = this.runtimes.get(accountId);
    if (!runtime) throw new Error("账号未启动，请重新连接");
    return runtime;
  }

  syncMailbox(accountId: string, path: string): Promise<unknown> {
    return this.requireRuntime(accountId).syncMailbox(path);
  }

  fillPreviews(accountId: string, messageIds: number[]) {
    return this.requireRuntime(accountId).fillPreviews(messageIds);
  }

  /** Background body prefetch; does nothing for an account that is not running. */
  prefetch(accountId: string, messageIds: number[]): void {
    this.runtimes.get(accountId)?.prefetch(messageIds);
  }

  downloadAttachment(accountId: string, messageId: number, attachmentId: number): Promise<string> {
    return this.requireRuntime(accountId).downloadAttachment(messageId, attachmentId);
  }

  loadBody(accountId: string, messageId: number) {
    return this.requireRuntime(accountId).loadBody(messageId);
  }

  setFlags(accountId: string, messageId: number, flags: FlagPatch): Promise<void> {
    return this.requireRuntime(accountId).setFlags(messageId, flags);
  }

  setThreadFlags(accountId: string, threadId: number, flags: FlagPatch): Promise<void> {
    return this.requireRuntime(accountId).setThreadFlags(threadId, flags);
  }

  markMailboxRead(accountId: string, path: string): Promise<number> {
    return this.requireRuntime(accountId).markMailboxRead(path);
  }

  deleteMessage(accountId: string, messageId: number): Promise<void> {
    return this.requireRuntime(accountId).deleteMessage(messageId);
  }

  deleteThread(
    accountId: string,
    threadId: number,
    options?: { permanent?: boolean },
  ): Promise<{ trashed: boolean }> {
    return this.requireRuntime(accountId).deleteThread(threadId, options);
  }

  saveDraft(accountId: string, input: SaveServerDraftInput) {
    return this.requireRuntime(accountId).saveDraft(input);
  }

  deleteDraftMessage(accountId: string, messageId: number): Promise<void> {
    return this.requireRuntime(accountId).deleteDraftMessage(messageId);
  }

  appendSent(accountId: string, raw: string): Promise<{ path: string }> {
    return this.requireRuntime(accountId).appendSent(raw);
  }

  async mailboxState(accountId: string, path: string) {
    return getMailboxState(accountId, path);
  }
}