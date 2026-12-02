import { ImapFlow } from "imapflow";
import type { ImapFlowOptions } from "imapflow";
import type { ProviderId, SyncStatus } from "../../shared/types.ts";
import {
  APP_VERSION,
  BACKGROUND_SYNC,
  IDLE_DELAY_MS,
  IDLE_ENABLED,
  INITIAL_HEADER_LIMIT,
  MAX_IDLE_MS,
  POLL_INTERVAL_MS,
  SECONDARY_HEADER_LIMIT,
} from "../config.ts";
import {
  deleteFromIndex,
  deleteMessageRow,
  getMailboxState,
  getMessageBody,
  getMessageByUid,
  getMessageRow,
  indexMessage,
  listMailboxRows,
  recomputeThread,
  replaceMailboxes,
  updateMessageFlags,
  updateMessageSnippet,
  type AccountRow,
  type MessageRow,
} from "../db/repo.ts";
import { getPassword } from "../auth/keychain.ts";
import {
  fetchAndStoreBody,
  fetchPreview,
  mailboxRole,
  syncMailbox,
  toMailboxDescriptors,
} from "./sync.ts";
import { providerPreset } from "./providers.ts";
import { errorMessage, log, withTimeout } from "../util.ts";

export type EventSink = (event: Record<string, unknown>) => void;

export interface FlagPatch {
  isUnread?: boolean;
  isStarred?: boolean;
}

export function imapOptions(
  email: string,
  password: string,
  provider: ProviderId,
  override?: Partial<ImapFlowOptions>,
) {
  const preset = providerPreset(provider);
  return {
    host: preset.host,
    port: preset.port,
    secure: preset.secure,
    auth: { user: email, pass: password },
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
  };
}

export async function testImapConnection(input: {
  email: string;
  password: string;
  provider: ProviderId;
}): Promise<number> {
  const client = new ImapFlow(imapOptions(input.email, input.password, input.provider));
  try {
    await withTimeout(client.connect(), 20_000, "连接超时，请检查网络或邮箱设置");
    const list = await client.list();
    return list.length;
  } catch (error) {
    const message = errorMessage(error);
    const authFailed = Boolean((error as { authenticationFailed?: boolean })?.authenticationFailed);
    if (authFailed || /auth|login|credential|invalid|password/i.test(message)) {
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
  private initialSyncDone = false;
  private backgroundSyncStarted = false;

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
      const password = this.passwordOverride ?? (await getPassword(this.account.email));
      const client = new ImapFlow(
        imapOptions(
          this.account.email,
          password,
          this.account.provider as ProviderId,
          this.connectionOverride,
        ),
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
      const result = await this.doSync("INBOX", INITIAL_HEADER_LIMIT);
      if (result.added > 0) {
        this.emit({ type: "mail", accountId: this.account.id, added: result.added });
      }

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
      const message = errorMessage(error);
      log("imap", `${this.account.email} connect failed: ${message}`);
      const authFailed = Boolean(
        (error as { authenticationFailed?: boolean })?.authenticationFailed,
      );
      this.setStatus({
        state:
          authFailed || /auth|login|credential|invalid|password/i.test(message)
            ? "auth"
            : "error",
        message,
      });
      this.scheduleReconnect();
    }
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
    this.emit({ type: "thread", accountId: this.account.id, threadId: row.thread_id });
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task, task);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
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
      this.emit({ type: "thread", accountId: this.account.id, threadId: row.thread_id });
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

  loadBody(accountId: string, messageId: number) {
    return this.requireRuntime(accountId).loadBody(messageId);
  }

  setFlags(accountId: string, messageId: number, flags: FlagPatch): Promise<void> {
    return this.requireRuntime(accountId).setFlags(messageId, flags);
  }

  deleteMessage(accountId: string, messageId: number): Promise<void> {
    return this.requireRuntime(accountId).deleteMessage(messageId);
  }

  appendSent(accountId: string, raw: string): Promise<{ path: string }> {
    return this.requireRuntime(accountId).appendSent(raw);
  }

  async mailboxState(accountId: string, path: string) {
    return getMailboxState(accountId, path);
  }
}