import { ImapFlow } from "imapflow";
import type { ImapFlowOptions } from "imapflow";
import { existsSync } from "node:fs";
import type { Notice } from "../../shared/errors.ts";
import type {
  BatchThreadResult,
  MailboxRole,
  ProviderId,
  Rule,
  ServerSettings,
  SyncStatus,
  ThreadAction,
} from "../../shared/types.ts";
import {
  APP_VERSION,
  BACKGROUND_SYNC,
  FLAG_RECONCILE_INTERVAL_MS,
  IDLE_DELAY_MS,
  IDLE_ENABLED,
  INITIAL_HEADER_LIMIT,
  MAX_IDLE_MS,
  POLL_INTERVAL_MS,
  PREFETCH_LIMIT,
  RULE_BATCH_LIMIT,
  SECONDARY_HEADER_LIMIT,
} from "../config.ts";
import {
  bumpMailboxUidNext,
  deleteDraftsByServerMessageId,
  deleteFromIndex,
  deleteMessageRow,
  deleteMessagesForMailbox,
  getAttachment,
  getMailboxRow,
  getMailboxState,
  getMessageBody,
  getMessageByUid,
  getMessageRow,
  getThreadRow,
  indexMessage,
  listInboxMessagesWithoutBody,
  listMailboxRows,
  listMessagesAfterId,
  listMessagesByThread,
  listMessagesForMailbox,
  listUnreadMessageRows,
  markMessagesRead,
  maxMessageId,
  recomputeThread,
  relocateMessageRow,
  removeMessageRows,
  renameMailboxPaths,
  renameMailboxState,
  replaceMailboxes,
  setMessageStructure,
  updateMessageFlags,
  updateMessageReplyTo,
  updateMessageSnippet,
  type AccountRow,
  type MailboxRow,
  type MessageRow,
} from "../db/repo.ts";
import { getPassword } from "../auth/keychain.ts";
import {
  getMicrosoftAccessToken,
  MicrosoftOAuthError,
} from "../auth/microsoft.ts";
import {
  fetchAndStoreBody,
  fetchPreview,
  fetchPreviews,
  fetchReplyTo,
  ingestMessage,
  mailboxRole,
  syncMailbox,
  toMailboxDescriptors,
} from "./sync.ts";
import { matchesHeadRule, matchesRule, type RuleCandidate } from "../../shared/rules.ts";
import {
  listRules,
  retargetRules,
  ruleCursor,
  setRuleCursor,
} from "../rules.ts";
import { reconcileMailboxFlags } from "./reconcile.ts";
import { FIXED_FOLDER_ROLES } from "../../shared/rules.ts";
import {
  isOAuthProvider,
  resolveAccountServers,
  resolveServers,
} from "./providers.ts";
import {
  fetchAttachmentPart,
  fetchRawSource,
  fetchStructure,
  fetchTextBody,
  storeAttachmentPart,
  storeTextBody,
} from "./prefetch.ts";
import { attachmentParts } from "./structure.ts";
import { AppError, toNotice } from "../errors.ts";
import { t } from "../i18n.ts";
import { errorMessage, log, makeSnippet, sleep, withTimeout } from "../util.ts";
import { enrichOtpWithAi } from "../otp.ts";
import { notifyNewMail } from "../notifications.ts";

/**
 * The API has always answered 500 for a failure raised inside the IMAP runtime
 * (the route's own checks answer 404 / 400 first), so these errors say so.
 */
const RUNTIME_STATUS = 500;
/** The attachment route reports a failed download as 502. */
const DOWNLOAD_STATUS = 502;
/** One exported message may not exceed this; the shell refuses it too. */
const MAX_EML_BYTES = 40 * 1024 * 1024;

export type EventSink = (event: Record<string, unknown>) => void;

/**
 * UIDs per UID STORE command in "mark all read". RFC 3501 caps a command line
 * at 1000 octets, and a UID list spends about seven per entry, so a hundred
 * keeps every batch inside the limit even for seven-digit UIDs.
 */
const UID_STORE_BATCH = 100;

/** The Reply-To addresses stored for a message, or an empty list. */
function storedReplyTo(json: string): Array<{ name?: string; address: string }> {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed)
      ? (parsed as Array<{ name?: string; address: string }>)
      : [];
  } catch {
    return [];
  }
}

/** Role keywords the UI can send instead of a folder path. */
const MOVE_ROLE_KEYWORDS = new Set(["archive", "inbox", "spam", "trash"]);
/** Created on servers that have no Archive folder of their own. */
function archiveFolderName(): string {
  return t("server.mailbox.archive");
}
/** The i18n key each role keyword is named by in a message. */
const MOVE_ROLE_KEY: Record<string, string> = {
  archive: "@mailbox.role.archive",
  inbox: "@mailbox.role.inbox",
  spam: "@mailbox.role.spam",
  trash: "@mailbox.role.trash",
};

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
  warning?: Notice;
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
    await withTimeout(
      client.connect(),
      20_000,
      new AppError("imap.connect_timeout", undefined, RUNTIME_STATUS),
    );
    const list = await client.list();
    return list.length;
  } catch (error) {
    const authFailed = Boolean((error as { authenticationFailed?: boolean })?.authenticationFailed);
    if (isAuthFailure(error, authFailed)) {
      if (input.accessToken) {
        throw new AppError("microsoft.imap_auth_failed", undefined, RUNTIME_STATUS);
      }
      throw new AppError("imap.auth_failed", undefined, RUNTIME_STATUS);
    }
    throw error;
  } finally {
    await client.logout().catch(() => {});
  }
}

/**
 * Whether a connection failure is a sign-in problem. A Microsoft error always
 * is; an imapflow failure is only classified by its own text.
 */
function isAuthFailure(error: unknown, authenticationFailed: boolean): boolean {
  if (error instanceof MicrosoftOAuthError) return true;
  if (error instanceof AppError) return error.code === "imap.auth_failed";
  return (
    authenticationFailed ||
    /auth|login|credential|invalid|password/i.test(errorMessage(error))
  );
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
  /** When each folder's flags were last reconciled with the server. */
  private lastReconcile = new Map<string, number>();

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
          // imapflow's own text; there is no code of ours for it.
          this.setStatus({ state: "error", message: { code: "internal", message: error.message } });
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
      // have to repeat the event here. Flags are reconciled on every connect:
      // whatever changed while the app was closed is only known to the server.
      await this.doSync("INBOX", INITIAL_HEADER_LIMIT, true);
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
      const message = errorMessage(error);
      log("imap", `${this.account.email} connect failed: ${message}`);
      const authFailed = Boolean(
        (error as { authenticationFailed?: boolean })?.authenticationFailed,
      );
      this.setStatus({
        state: isAuthFailure(error, authFailed) ? "auth" : "error",
        message: toNotice(error),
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

  /**
   * Runs a sync of `path` after a short debounce. `reconcile` also compares
   * the flags of every stored message, which a plain incremental sync does
   * not do.
   */
  private scheduleIdleSync(delayMs: number, path = "INBOX", reconcile = false): void {
    if (this.idleSyncTimer) clearTimeout(this.idleSyncTimer);
    this.idleSyncTimer = setTimeout(() => {
      this.idleSyncTimer = null;
      void this.syncMailbox(path, INITIAL_HEADER_LIMIT, { reconcile }).catch((error) => {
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
    // A bulk store makes the server report every flagged message. The local
    // rows are updated once for the whole batch, so the per-message path would
    // only repeat that work and flood the UI with one event per message.
    if (this.bulkFlagging) return;
    // IDLE may report a flag change without saying which message changed, and
    // a message the index does not have cannot be updated either. Both cases
    // are answered by comparing the folder's flags with the server.
    if (typeof data.uid !== "number" || !data.flags) {
      this.scheduleIdleSync(300, data.path, true);
      return;
    }
    const row = getMessageByUid(
      this.account.id,
      data.path,
      Number(mailbox.uidValidity),
      data.uid,
    );
    if (!row) {
      this.scheduleIdleSync(300, data.path, true);
      return;
    }
    const isUnread = !data.flags.has("\\Seen");
    const isStarred = data.flags.has("\\Flagged");
    const isAnswered = data.flags.has("\\Answered");
    if (
      Boolean(row.is_unread) === isUnread &&
      Boolean(row.is_starred) === isStarred &&
      Boolean(row.is_answered) === isAnswered
    ) {
      return;
    }
    updateMessageFlags(row.id, { isUnread, isStarred, isAnswered });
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
        throw new AppError("attachment.not_found", undefined, DOWNLOAD_STATUS);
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
      if (!content) {
        throw new AppError("attachment.missing_on_server", undefined, DOWNLOAD_STATUS);
      }
      return storeAttachmentPart(this.account.id, row, attachment, content);
    });
  }

  /**
   * The message exactly as the server stores it, for an .eml export. Attachments
   * are part of that byte stream, so a big mail is refused instead of
   * travelling through the local API.
   */
  downloadSource(messageId: number): Promise<Buffer> {
    return this.enqueue(async () => {
      const row = getMessageRow(messageId);
      if (!row) throw new AppError("message.not_found", undefined, 404);

      const client = this.requireClient();
      const lock = await client.getMailboxLock(row.mailbox_path);
      let source: Buffer | null = null;
      try {
        source = await fetchRawSource(client, row);
      } finally {
        lock.release();
      }
      await this.reselectInbox(client);

      if (!source) {
        throw new AppError("message.source_missing", undefined, DOWNLOAD_STATUS);
      }
      if (source.byteLength > MAX_EML_BYTES) {
        throw new AppError(
          "message.eml_too_large",
          { max: Math.round(MAX_EML_BYTES / (1024 * 1024)) },
          413,
        );
      }
      return source;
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
      throw new AppError("imap.not_connected", undefined, RUNTIME_STATUS);
    }
    return this.client;
  }

  private async doSync(
    path: string,
    limit: number,
    forceReconcile = false,
  ): Promise<{
    added: number;
    scanned: number;
    limitHit: boolean;
    /** Folders that received mail from a rule and have to be fetched again. */
    needsSync: string[];
  }> {
    const client = this.requireClient();
    this.setStatus({ state: "syncing", progress: path });
    try {
      const role = mailboxRole(path);
      // A banner needs the messages this sync stores, so note where the folder
      // stood. The first sync of a folder (and a rebuild after UIDVALIDITY
      // changed) is a backfill rather than "new mail" and stays silent.
      const previous = getMailboxState(this.account.id, path);
      const serverValidity = client.mailbox ? Number(client.mailbox.uidValidity ?? 0) : 0;
      const isInbox = path.toUpperCase() === "INBOX";
      const announce =
        isInbox && previous !== null && Number(previous.uid_validity) === serverValidity;
      // The id the inbox stood at before this sync: the mail stored after it
      // is what the rules of the account get to see.
      const beforeId = isInbox ? maxMessageId(this.account.id, path) : 0;
      const result = await syncMailbox(
        { accountId: this.account.id, client, role },
        path,
        { limit },
      );
      // Flags changed on another device, or while this app was closed, are
      // invisible to the fetch above, and so are messages it did not notice.
      // Catching up here keeps unread counts, the Dock badge and the folder
      // itself honest.
      const reconciled = await this.reconcileFlags(client, path, role, forceReconcile);
      // The rules of the account file the mail that just arrived. They only
      // run on the inbox: mail that a rule filed is no longer in the inbox,
      // so it cannot be filed a second time.
      let ruleFolders: string[] = [];
      if (isInbox) {
        const rules = listRules(this.account.id);
        if (rules.length) {
          if (previous === null) {
            // The first sync of the inbox is a backfill of the mail that was
            // already there. The rules leave it alone; the user runs a rule
            // by hand for the mail that is in the inbox already.
            setRuleCursor(this.account.id, maxMessageId(this.account.id, path));
          } else {
            // The mail the rules have not looked at yet, oldest first.
            const fresh = listMessagesAfterId(
              this.account.id,
              path,
              ruleCursor(this.account.id),
              RULE_BATCH_LIMIT,
            ).reverse();
            const applied = await this.applyRules(fresh, rules);
            ruleFolders = applied.needsSync;
            if (fresh.length) {
              setRuleCursor(
                this.account.id,
                fresh.reduce((highest, row) => Math.max(highest, row.id), 0),
              );
            }
          }
        }
      }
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
      const added = result.added + (reconciled?.added ?? 0);
      if (added > 0) {
        this.emit({ type: "mail", accountId: this.account.id, added });
        if (announce) {
          const fresh = listMessagesAfterId(this.account.id, path, beforeId, PREFETCH_LIMIT);
          notifyNewMail(fresh.slice(0, 3), added);
          // Mail that just arrived is what the user reads next.
          this.prefetch(fresh.map((row) => row.id));
        }
      }
      return { ...result, added, needsSync: ruleFolders };
    } catch (error) {
      this.setStatus({ state: "error", message: toNotice(error) });
      throw error;
    }
  }

  /**
   * Reconciles a folder with the server after a sync. Which messages exist is
   * checked every time (one cheap command, and it catches a message that
   * arrived while the sync was running); comparing the flags of every stored
   * message is the expensive part and runs once per interval, or whenever the
   * caller asks for it (connecting, or a manual refresh). A failed
   * reconciliation must not fail the sync that triggered it.
   */
  private async reconcileFlags(
    client: ImapFlow,
    path: string,
    role: MailboxRole,
    force: boolean,
  ): Promise<Awaited<ReturnType<typeof reconcileMailboxFlags>> | null> {
    if (FLAG_RECONCILE_INTERVAL_MS <= 0 && !force) return null;
    const last = this.lastReconcile.get(path) ?? 0;
    const checkFlags = force || Date.now() - last >= FLAG_RECONCILE_INTERVAL_MS;
    if (checkFlags) this.lastReconcile.set(path, Date.now());
    let result: Awaited<ReturnType<typeof reconcileMailboxFlags>>;
    try {
      result = await reconcileMailboxFlags(
        { accountId: this.account.id, client, role },
        path,
        { flags: checkFlags },
      );
    } catch (error) {
      log("imap", `${this.account.email} flag reconcile ${path} failed: ${errorMessage(error)}`);
      return null;
    }
    if (!result.changed && !result.removed && !result.added) return result;
    // Each event makes the UI reload one conversation and schedules a list
    // refresh. A large reconciliation must not turn into hundreds of them.
    // A thread that gained a message is new mail rather than a flag change,
    // so it is announced as such.
    for (const threadId of result.threadIds.slice(0, 50)) {
      this.emit({
        type: "thread",
        accountId: this.account.id,
        threadId,
        ...(result.added > 0 ? {} : { origin: "flags" as const }),
      });
    }
    if (result.removed > 0 || result.threadIds.length > 50) {
      this.emit({ type: "mail", accountId: this.account.id });
    }
    return result;
  }

  syncMailbox(
    path: string,
    limit: number = INITIAL_HEADER_LIMIT,
    options?: { reconcile?: boolean },
  ): Promise<{ added: number; scanned: number; limitHit: boolean }> {
    return this.enqueue(() => this.doSync(path, limit, options?.reconcile === true)).then(
      async (result) => {
        // Queued only after the sync itself finished: a sync started from
        // inside the queue would wait for the task that is waiting for it.
        for (const folder of result.needsSync) {
          try {
            await this.syncMailbox(folder, SECONDARY_HEADER_LIMIT);
          } catch (error) {
            log(
              "imap",
              `${this.account.email} sync after rule failed: ${errorMessage(error)}`,
            );
          }
        }
        return result;
      },
    );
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
          // One round trip per part for the whole folder, not per message.
          const previews = await fetchPreviews(client, group);
          for (const row of group) {
            const snippet = previews.get(row.id);
            if (!snippet) continue;
            try {
              updateMessageSnippet(row.id, snippet);
              indexMessage(row.id);
              // The rules just had their one look at this mail; a model only
              // joins in when they came up empty, and the row is refreshed
              // once it answers so the code shows up without a reload.
              void enrichOtpWithAi(row.id)
                .then((found) => {
                  if (!found) return;
                  this.emit({
                    type: "thread",
                    accountId: this.account.id,
                    threadId: row.thread_id,
                  });
                })
                .catch(() => {});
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
      if (!row) throw new AppError("message.not_found", undefined, RUNTIME_STATUS);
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
      if (!row) throw new AppError("message.not_found", undefined, RUNTIME_STATUS);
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
      if (!messages.length) throw new AppError("message.not_found", undefined, RUNTIME_STATUS);
      if (messages.some((message) => message.account_id !== this.account.id)) {
        throw new AppError("message.wrong_account", undefined, RUNTIME_STATUS);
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
          throw new AppError("mailbox.recreated", undefined, RUNTIME_STATUS);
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
            if (!stored) {
              throw new AppError("imap.flag_store_refused", undefined, RUNTIME_STATUS);
            }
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
      if (!row) throw new AppError("message.not_found", undefined, RUNTIME_STATUS);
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
   * the "delete permanently" action in the Trash folder uses. `trashed` tells
   * the UI which toast to show when the account has no Trash folder.
   */
  deleteThread(
    threadId: number,
    options?: { permanent?: boolean },
  ): Promise<{ trashed: boolean }> {
    return this.enqueue(async () => {
      const messages = listMessagesByThread(threadId);
      if (!messages.length) throw new AppError("message.not_found", undefined, RUNTIME_STATUS);
      if (messages.some((message) => message.account_id !== this.account.id)) {
        throw new AppError("message.wrong_account", undefined, RUNTIME_STATUS);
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
   * Finds the folder a move or a source filter names. `target` is either the
   * exact path of a folder of this account or one of the role keywords the UI
   * uses: `archive`, `inbox`, `spam`, `trash`.
   */
  private resolveMailbox(target: string): MailboxRow {
    const boxes = listMailboxRows(this.account.id);
    const wanted = target.trim();
    const exact =
      boxes.find((box) => box.path === wanted) ??
      boxes.find((box) => box.path.toLowerCase() === wanted.toLowerCase());
    if (exact) return exact;

    const keyword = wanted.toLowerCase();
    if (!MOVE_ROLE_KEYWORDS.has(keyword)) {
      throw new AppError("mailbox.move_target_not_found", { name: wanted }, RUNTIME_STATUS);
    }
    const byRole = boxes.find((box) => box.role === keyword);
    if (byRole) return byRole;
    if (keyword === "archive") {
      // Gmail has no Archive folder. Archiving there means moving the copy
      // out of the inbox into All Mail, which already holds every message.
      const all = boxes.find((box) => box.role === "all");
      if (all) return all;
    }
    throw new AppError(
      "mailbox.role_missing",
      { role: MOVE_ROLE_KEY[keyword] ?? wanted },
      RUNTIME_STATUS,
    );
  }

  /**
   * Like `resolveMailbox`, for a move destination. An account with nowhere to
   * archive into gets an Archive folder created on the server, the way a mail
   * client does the first time something is archived there.
   */
  private async resolveTargetMailbox(target: string): Promise<MailboxRow> {
    try {
      return this.resolveMailbox(target);
    } catch (error) {
      if (target.trim().toLowerCase() !== "archive") throw error;
    }
    const client = this.requireClient();
    const created = await client.mailboxCreate(archiveFolderName());
    const list = await client.list();
    replaceMailboxes(this.account.id, toMailboxDescriptors(list));
    const boxes = listMailboxRows(this.account.id);
    const box =
      boxes.find((item) => item.path === created.path) ??
      boxes.find((item) => item.role === "archive");
    if (!box) {
      throw new AppError(
        "mailbox.archive_not_listed",
        { role: "@mailbox.role.archive" },
        RUNTIME_STATUS,
      );
    }
    log("imap", `${this.account.email} created archive folder ${box.path}`);
    return box;
  }

  /** Folder paths a thread action is limited to, or null for all of them. */
  private resolveSourcePaths(sources?: string[]): Set<string> | null {
    if (!sources?.length) return null;
    const paths = new Set<string>();
    for (const source of sources) {
      try {
        paths.add(this.resolveMailbox(source).path.toLowerCase());
      } catch {
        // A folder that no longer exists matches nothing.
      }
    }
    return paths;
  }

  /**
   * Moves messages to another folder on the server and follows them in the
   * local index. The rows keep their body and attachments: only the folder
   * and the UID there change, which is what lets an archived or filed message
   * open instantly.
   */
  private async moveRows(
    rows: MessageRow[],
    target: MailboxRow,
  ): Promise<{ moved: number; lost: number; threadIds: number[] }> {
    const client = this.requireClient();
    const groups = new Map<string, MessageRow[]>();
    for (const row of rows) {
      if (row.mailbox_path.toLowerCase() === target.path.toLowerCase()) continue;
      if (!row.uid) continue;
      const group = groups.get(row.mailbox_path) ?? [];
      group.push(row);
      groups.set(row.mailbox_path, group);
    }
    if (!groups.size) return { moved: 0, lost: 0, threadIds: [] };

    const relocated: Array<{ row: MessageRow; uid: number; uidValidity: number }> = [];
    const unlocated: MessageRow[] = [];
    for (const [path, group] of groups) {
      const lock = await client.getMailboxLock(path);
      try {
        for (const row of group) {
          const result = await client.messageMove(row.uid, target.path, { uid: true });
          if (!result) {
            throw new AppError("imap.move_refused", { name: target.name }, RUNTIME_STATUS);
          }
          // UIDPLUS reports the new UID; without it the copy is located below.
          const uid = Number(result.uidMap?.get(row.uid) ?? 0);
          const uidValidity = result.uidValidity ? Number(result.uidValidity) : 0;
          if (uid > 0 && uidValidity > 0) relocated.push({ row, uid, uidValidity });
          else unlocated.push(row);
        }
      } finally {
        lock.release();
      }
    }

    if (unlocated.length) {
      const lock = await client.getMailboxLock(target.path);
      try {
        const uidValidity = client.mailbox ? Number(client.mailbox.uidValidity ?? 0) : 0;
        for (const row of unlocated) {
          let uid = 0;
          if (row.message_id) {
            const found = await client.search(
              { header: { "message-id": row.message_id } },
              { uid: true },
            );
            if (Array.isArray(found) && found.length) {
              uid = Math.max(...found.map(Number).filter(Number.isFinite));
            }
          }
          if (uid > 0 && uidValidity > 0) relocated.push({ row, uid, uidValidity });
        }
      } finally {
        lock.release();
      }
    }

    const threads = new Set<number>();
    const junkAdd: number[] = [];
    const junkRemove: number[] = [];
    for (const { row, uid, uidValidity } of relocated) {
      // The target may already hold this message (Gmail keeps one copy in All
      // Mail). The moved copy replaces it instead of colliding with it.
      const existing = getMessageByUid(this.account.id, target.path, uidValidity, uid);
      if (existing && existing.id !== row.id) removeMessageRows([existing.id]);
      relocateMessageRow(row.id, {
        mailboxPath: target.path,
        role: target.role,
        uid,
        uidValidity,
      });
      bumpMailboxUidNext(this.account.id, target.path, uid);
      threads.add(row.thread_id);
      if (target.role === "spam" && row.role !== "spam") junkAdd.push(uid);
      if (row.role === "spam" && target.role !== "spam") junkRemove.push(uid);
    }

    // The \Junk keyword is what spam filters train on; not every server keeps
    // it, so a refusal here must not fail the move.
    if (junkAdd.length || junkRemove.length) {
      const lock = await client.getMailboxLock(target.path);
      try {
        if (junkAdd.length) {
          await client.messageFlagsAdd(junkAdd, ["\\Junk"], { uid: true, silent: true });
        }
        if (junkRemove.length) {
          await client.messageFlagsRemove(junkRemove, ["\\Junk"], { uid: true, silent: true });
        }
      } catch (error) {
        log("imap", `${this.account.email} junk flag update failed: ${errorMessage(error)}`);
      } finally {
        lock.release();
      }
    }

    await this.reselectInbox(client);

    // A copy that was moved but could not be located has to go: keeping the
    // old row would show the message in a folder it left. The folder sync
    // after this task brings the moved copy back.
    const lost = rows.filter(
      (row) =>
        row.uid > 0 &&
        !relocated.some((item) => item.row.id === row.id) &&
        row.mailbox_path.toLowerCase() !== target.path.toLowerCase(),
    );
    for (const row of lost) threads.add(row.thread_id);
    if (lost.length) removeMessageRows(lost.map((row) => row.id));
    for (const threadId of threads) recomputeThread(threadId);
    for (const threadId of threads) {
      this.emit({ type: "thread", accountId: this.account.id, threadId });
    }
    return { moved: relocated.length, lost: lost.length, threadIds: [...threads] };
  }

  /**
   * Moves a conversation to another folder. `sources` limits which copies
   * move (folder paths or role keywords); without it every non-draft message
   * of the conversation moves.
   */
  moveThread(
    threadId: number,
    target: string,
    sources?: string[],
  ): Promise<{ moved: number; target: string }> {
    let needsSync: string | null = null;
    return this.enqueue(async () => {
      const messages = listMessagesByThread(threadId);
      if (!messages.length) throw new AppError("message.not_found", undefined, RUNTIME_STATUS);
      if (messages.some((message) => message.account_id !== this.account.id)) {
        throw new AppError("message.wrong_account", undefined, RUNTIME_STATUS);
      }
      const box = await this.resolveTargetMailbox(target);
      const sourcePaths = this.resolveSourcePaths(sources);
      const rows = messages.filter(
        (message) =>
          !message.is_draft &&
          message.role !== "drafts" &&
          (!sourcePaths || sourcePaths.has(message.mailbox_path.toLowerCase())),
      );
      if (!rows.length) return { moved: 0, target: box.path };
      const result = await this.moveRows(rows, box);
      if (result.lost > 0) needsSync = box.path;
      return { moved: result.moved, target: box.path };
    }).then(async (result) => {
      // Queued only after the move itself finished: a sync started from
      // inside the queue would wait for the task that is waiting for it.
      if (needsSync) {
        try {
          await this.syncMailbox(needsSync, SECONDARY_HEADER_LIMIT);
        } catch (error) {
          log("imap", `${this.account.email} sync after move failed: ${errorMessage(error)}`);
        }
      }
      return result;
    });
  }

  moveMessage(messageId: number, target: string): Promise<{ moved: number; target: string }> {
    let needsSync: string | null = null;
    return this.enqueue(async () => {
      const row = getMessageRow(messageId);
      if (!row) throw new AppError("message.not_found", undefined, RUNTIME_STATUS);
      if (row.account_id !== this.account.id) {
        throw new AppError("message.wrong_account", undefined, RUNTIME_STATUS);
      }
      if (row.is_draft || row.role === "drafts") {
        throw new AppError("draft.not_movable", undefined, RUNTIME_STATUS);
      }
      const box = await this.resolveTargetMailbox(target);
      const result = await this.moveRows([row], box);
      if (result.lost > 0) needsSync = box.path;
      return { moved: result.moved, target: box.path };
    }).then(async (result) => {
      if (needsSync) {
        try {
          await this.syncMailbox(needsSync, SECONDARY_HEADER_LIMIT);
        } catch (error) {
          log("imap", `${this.account.email} sync after move failed: ${errorMessage(error)}`);
        }
      }
      return result;
    });
  }

  /**
   * The mail a rule is matched against, read from the local index.
   */
  private ruleCandidate(row: MessageRow): RuleCandidate {
    const readAddresses = (raw: string): string[] => {
      try {
        const parsed = JSON.parse(raw) as Array<{ address?: string }>;
        if (!Array.isArray(parsed)) return [];
        return parsed
          .map((item) => (typeof item === "string" ? item : (item?.address ?? "")))
          .filter((address) => address.length > 0);
      } catch {
        return [];
      }
    };
    return {
      subject: row.subject ?? "",
      from: row.from_address ?? "",
      fromName: row.from_name ?? undefined,
      to: readAddresses(row.to_json),
      cc: readAddresses(row.cc_json),
      hasAttachment: Boolean(row.has_attachment),
      receivedAt: row.date_received ?? row.date_sent ?? "",
      body: row.snippet || null,
    };
  }

  /**
   * The body of a mail for the condition that looks at it. The stored body is
   * used when the mail has been opened before; otherwise the beginning of the
   * mail is fetched, which is enough to find a keyword in it.
   */
  private async ruleBodyText(row: MessageRow): Promise<string | null> {
    const stored = getMessageBody(row.id);
    if (stored?.text) return stored.text;
    if (stored?.html) return stored.html;
    try {
      const preview = await fetchPreview(this.requireClient(), row);
      return preview || null;
    } catch {
      return null;
    }
  }

  /** The delimiter the account's folders use, "/" when the server does not say. */
  private folderDelimiter(): string {
    return listMailboxRows(this.account.id)[0]?.delimiter || "/";
  }

  /**
   * The folders that may hold a new folder: the ones that are not below
   * another folder themselves. A folder below another one cannot hold a
   * third level.
   */
  private topLevelFolders(): MailboxRow[] {
    const delimiter = this.folderDelimiter();
    return listMailboxRows(this.account.id).filter(
      (box) => !box.path.includes(delimiter),
    );
  }

  /**
   * Creates a folder on the server. `parentPath` puts it under an existing
   * folder, which is how the two levels of the sidebar come about.
   */
  createMailbox(name: string, parentPath?: string): Promise<MailboxRow> {
    return this.enqueue(async () => {
      const client = this.requireClient();
      const clean = name.trim();
      if (!clean) throw new AppError("mailbox.name_required", undefined, RUNTIME_STATUS);
      const delimiter = this.folderDelimiter();
      if (clean.includes(delimiter)) {
        throw new AppError("mailbox.name_invalid", { name: clean }, RUNTIME_STATUS);
      }
      const parent = parentPath
        ? listMailboxRows(this.account.id).find((box) => box.path === parentPath)
        : null;
      if (parentPath && !parent) {
        throw new AppError("mailbox.not_found", { path: parentPath }, RUNTIME_STATUS);
      }
      // A folder below another one cannot hold a folder of its own: the
      // folders are at most two levels deep.
      if (parent && parent.path.includes(delimiter)) {
        throw new AppError("mailbox.too_deep", undefined, RUNTIME_STATUS);
      }
      const segments = parent
        ? [...parent.path.split(delimiter), clean]
        : [clean];
      await client.mailboxCreate(segments);
      const list = await client.list();
      replaceMailboxes(this.account.id, toMailboxDescriptors(list));
      const created = listMailboxRows(this.account.id).find(
        (box) => box.path === segments.join(delimiter),
      );
      if (!created) {
        throw new AppError("mailbox.create_failed", { name: clean }, RUNTIME_STATUS);
      }
      log("imap", `${this.account.email} created folder ${created.path}`);
      return created;
    });
  }

  /**
   * Moves a folder on the server: under another folder, back to the top, or
   * to a new name. The mail stored in it follows, and so do the rules that
   * file into it.
   */
  moveMailbox(
    path: string,
    parentPath: string | null,
    newName?: string,
  ): Promise<MailboxRow> {
    return this.enqueue(async () => {
      const client = this.requireClient();
      const boxes = listMailboxRows(this.account.id);
      const box = boxes.find((item) => item.path === path);
      if (!box) throw new AppError("mailbox.not_found", { path }, RUNTIME_STATUS);
      // The inbox, the sent mail and the drafts stay where they are.
      if (FIXED_FOLDER_ROLES.includes(box.role)) {
        throw new AppError("mailbox.fixed", undefined, RUNTIME_STATUS);
      }
      const delimiter = this.folderDelimiter();
      const leaf = newName?.trim() || path.split(delimiter).pop() || path;
      if (leaf.includes(delimiter)) {
        throw new AppError("mailbox.name_invalid", { name: leaf }, RUNTIME_STATUS);
      }
      const parent = parentPath
        ? boxes.find((item) => item.path === parentPath)
        : null;
      if (parentPath && !parent) {
        throw new AppError("mailbox.not_found", { path: parentPath }, RUNTIME_STATUS);
      }
      // A folder cannot be moved into itself or into one of its own folders.
      if (
        parentPath &&
        (parentPath === path || parentPath.startsWith(path + delimiter))
      ) {
        throw new AppError("mailbox.move_into_itself", undefined, RUNTIME_STATUS);
      }
      // A folder that holds folders cannot be filed under another one: the
      // folders below it would end up on a third level.
      const currentParent = path.includes(delimiter)
        ? path.slice(0, path.lastIndexOf(delimiter))
        : "";
      if (parentPath !== currentParent) {
        const holdsFolders = boxes.some((item) =>
          item.path.startsWith(path + delimiter),
        );
        if (holdsFolders) {
          throw new AppError("mailbox.move_has_children", undefined, RUNTIME_STATUS);
        }
      }
      // The folder it goes under has to be a top-level one.
      if (parent && parent.path.includes(delimiter)) {
        throw new AppError("mailbox.too_deep", undefined, RUNTIME_STATUS);
      }
      const segments = parent ? [...parent.path.split(delimiter), leaf] : [leaf];
      const target = segments.join(delimiter);
      if (target === path) return box;
      await client.mailboxRename(path, segments);
      const list = await client.list();
      replaceMailboxes(this.account.id, toMailboxDescriptors(list));
      // The mail stored under the old path follows the folder.
      renameMailboxPaths(this.account.id, path, target, delimiter);
      // So does the sync cursor, or the folder fetches everything again.
      renameMailboxState(this.account.id, path, target, delimiter);
      // The rules that file into it keep filing into it.
      retargetRules(this.account.id, path, target, delimiter);
      log("imap", `${this.account.email} moved folder ${path} to ${target}`);
      const moved = listMailboxRows(this.account.id).find(
        (item) => item.path === target,
      );
      if (!moved) {
        throw new AppError("mailbox.move_failed", { name: leaf }, RUNTIME_STATUS);
      }
      return moved;
    });
  }

  /**
   * Removes a folder from the server, with the mail in it. The rules that
   * filed into it keep their place and say that their target is gone.
   */
  deleteMailbox(path: string): Promise<void> {
    return this.enqueue(async () => {
      const client = this.requireClient();
      const boxes = listMailboxRows(this.account.id);
      const box = boxes.find((item) => item.path === path);
      if (!box) throw new AppError("mailbox.not_found", { path }, RUNTIME_STATUS);
      if (FIXED_FOLDER_ROLES.includes(box.role)) {
        throw new AppError("mailbox.fixed", undefined, RUNTIME_STATUS);
      }
      await client.mailboxDelete(path);
      const list = await client.list();
      replaceMailboxes(this.account.id, toMailboxDescriptors(list));
      // The folder is gone from the server, so its mail is gone too. A server
      // that removes the folders below it takes their mail with them.
      const delimiter = this.folderDelimiter();
      for (const item of boxes) {
        if (item.path !== path && !item.path.startsWith(path + delimiter)) continue;
        deleteMessagesForMailbox(this.account.id, item.path);
      }
      log("imap", `${this.account.email} deleted folder ${path}`);
    });
  }

  /**
   * Files the mail that matches a rule of this account. The first rule that
   * matches a mail wins, so the order of the rules is the order they are tried
   * in.
   *
   * The mail is moved out of the inbox, or copied into the folder when the
   * rule keeps it in the inbox. The folders that received mail are returned,
   * so the caller can sync them: a copy is only in the local index after the
   * folder was fetched again.
   */
  private async applyRules(
    rows: MessageRow[],
    rules: Rule[],
  ): Promise<{ filed: number; needsSync: string[] }> {
    const usable = rules.filter(
      (rule) => rule.enabled && rule.targetPath.trim() && rule.conditions.length > 0,
    );
    if (!usable.length || !rows.length) return { filed: 0, needsSync: [] };
    const client = this.requireClient();
    const needsSync = new Set<string>();
    let filed = 0;
    for (const row of rows) {
      if (row.is_draft || row.role === "drafts") continue;
      if (!row.uid) continue;
      const candidate = this.ruleCandidate(row);
      const rule = usable.find((item) => matchesHeadRule(item, candidate));
      if (!rule) continue;
      if (rule.conditions.some((condition) => condition.field === "body")) {
        const body = await this.ruleBodyText(row);
        if (!matchesRule(rule, { ...candidate, body })) continue;
      }
      let target: MailboxRow;
      try {
        target = this.resolveMailbox(rule.targetPath);
      } catch {
        // A folder that is gone files mail nowhere; the rule waits for the
        // folder to come back.
        continue;
      }
      // A rule that files into the folder the mail already sits in would
      // never stop.
      if (target.path.toLowerCase() === row.mailbox_path.toLowerCase()) continue;
      try {
        if (rule.keepInInbox) {
          const copied = await client.messageCopy(row.uid, target.path, { uid: true });
          if (!copied) continue;
          needsSync.add(target.path);
          filed += 1;
        } else {
          const result = await this.moveRows([row], target);
          if (result.moved > 0) filed += result.moved;
          if (result.lost > 0) needsSync.add(target.path);
        }
      } catch (error) {
        log(
          "imap",
          `${this.account.email} rule ${rule.id} failed: ${errorMessage(error)}`,
        );
      }
    }
    return { filed, needsSync: [...needsSync] };
  }

  /**
   * Files the mail already in the inbox, the way a rule does when mail
   * arrives. Used by the settings page to run a rule over the mail that is
   * there now.
   */
  applyRulesToInbox(ruleId?: string): Promise<{ filed: number }> {
    return this.enqueue(async () => {
      const rules = listRules(this.account.id).filter(
        (rule) => !ruleId || rule.id === ruleId,
      );
      const inbox = listMailboxRows(this.account.id).find(
        (box) => box.role === "inbox",
      );
      if (!inbox) return { filed: 0, needsSync: [] };
      const rows = listMessagesForMailbox(this.account.id, inbox.path);
      return this.applyRules(rows, rules);
    }).then(async (result) => {
      // Outside the queue: a sync started from inside it would wait for the
      // task that is waiting for it.
      for (const path of result.needsSync) {
        try {
          await this.syncMailbox(path, SECONDARY_HEADER_LIMIT);
        } catch (error) {
          log(
            "imap",
            `${this.account.email} sync after rule failed: ${errorMessage(error)}`,
          );
        }
      }
      return { filed: result.filed };
    });
  }

  /**
   * Permanently removes every message of a Trash or Spam folder. There is no
   * undo, which is why the API only accepts those two roles.
   */
  emptyMailbox(path: string): Promise<number> {
    return this.enqueue(async () => {
      const box = getMailboxRow(this.account.id, path);
      if (!box) throw new AppError("mailbox.not_found", undefined, RUNTIME_STATUS);
      if (box.role !== "trash" && box.role !== "spam") {
        throw new AppError(
          "mailbox.empty_unsupported",
          { trash: "@mailbox.role.trash", spam: "@mailbox.role.spam" },
          RUNTIME_STATUS,
        );
      }
      const rows = listMessagesForMailbox(this.account.id, path);
      if (!rows.length) return 0;
      const client = this.requireClient();
      const lock = await client.getMailboxLock(path);
      this.bulkFlagging = true;
      try {
        // A UID identifies a message only inside one UIDVALIDITY generation.
        // After the server rebuilt the folder the cached UIDs can point at
        // other mail, so refuse instead of deleting the wrong messages.
        const serverValidity = client.mailbox ? Number(client.mailbox.uidValidity ?? 0) : 0;
        if (rows.some((row) => row.uid > 0 && Number(row.uid_validity) !== serverValidity)) {
          throw new AppError("mailbox.recreated", undefined, RUNTIME_STATUS);
        }
        const uids = rows.map((row) => Number(row.uid)).filter((uid) => uid > 0);
        for (let index = 0; index < uids.length; index += UID_STORE_BATCH) {
          const deleted = await client.messageDelete(
            uids.slice(index, index + UID_STORE_BATCH),
            { uid: true },
          );
          if (!deleted) throw new AppError("imap.delete_refused", undefined, RUNTIME_STATUS);
        }
      } finally {
        this.bulkFlagging = false;
        lock.release();
      }
      await this.reselectInbox(client);
      const removed = removeMessageRows(rows.map((row) => row.id));
      this.emit({ type: "mail", accountId: this.account.id });
      return removed;
    });
  }

  /**
   * The Reply-To addresses of a message, read from the server when the stored
   * copy has none. A message that cannot be reached (offline, expunged) keeps
   * its empty list and the caller falls back to From.
   */
  replyTo(messageId: number): Promise<Array<{ name?: string; address: string }>> {
    return this.enqueue(async () => {
      const row = getMessageRow(messageId);
      if (!row) return [];
      const stored = storedReplyTo(row.reply_to_json);
      if (stored.length || row.reply_to_checked || !row.uid) return stored;
      const client = this.requireClient();
      const lock = await client.getMailboxLock(row.mailbox_path);
      let addresses: Array<{ name?: string; address: string }>;
      try {
        addresses = await fetchReplyTo(client, row);
      } finally {
        lock.release();
      }
      await this.reselectInbox(client);
      updateMessageReplyTo(row.id, addresses);
      return addresses;
    });
  }

  /** Stores \Answered on a message the user just replied to. */
  setAnswered(messageId: number): Promise<void> {
    return this.enqueue(async () => {
      const row = getMessageRow(messageId);
      if (!row || row.is_answered || !row.uid) return;
      const client = this.requireClient();
      const lock = await client.getMailboxLock(row.mailbox_path);
      try {
        const stored = await client.messageFlagsAdd(row.uid, ["\\Answered"], {
          uid: true,
          silent: true,
        });
        if (!stored) return;
      } finally {
        lock.release();
      }
      await this.reselectInbox(client);
      updateMessageFlags(row.id, { isAnswered: true });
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
        boxes.find((box) => mailboxRole(box.path) === "drafts");
      if (!drafts) {
        throw new AppError(
          "mailbox.role_missing",
          { role: "@mailbox.role.drafts" },
          RUNTIME_STATUS,
        );
      }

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
        if (!appended) throw new AppError("imap.append_refused", undefined, RUNTIME_STATUS);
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
          throw new AppError("imap.append_uid_missing", undefined, RUNTIME_STATUS);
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

      let warning: Notice | undefined;
      if (replace && replace.id !== newId) {
        try {
          const previousLock = await client.getMailboxLock(replace.mailbox_path);
          try {
            await client.messageDelete(replace.uid, { uid: true });
          } finally {
            previousLock.release();
          }
        } catch (error) {
          warning = {
            code: "draft.previous_copy_not_removed",
            params: { detail: errorMessage(error) },
          };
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
      if (!row) throw new AppError("draft.not_found", undefined, RUNTIME_STATUS);
      if (row.account_id !== this.account.id) {
        throw new AppError("draft.wrong_account", undefined, RUNTIME_STATUS);
      }
      if (!row.is_draft && row.role !== "drafts") {
        throw new AppError("draft.not_a_draft", undefined, RUNTIME_STATUS);
      }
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
        boxes.find((box) => mailboxRole(box.path) === "sent");
      if (!sent) {
        throw new AppError(
          "mailbox.role_missing",
          { role: "@mailbox.role.sent" },
          RUNTIME_STATUS,
        );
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
   * Close every connection. Used when the connections have to be rebuilt:
   * after the machine was asleep the sockets are dead, and a fresh connection
   * picks the mail of the sleeping hours up.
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
    if (!runtime) throw new AppError("accounts.not_running", undefined, RUNTIME_STATUS);
    return runtime;
  }

  syncMailbox(accountId: string, path: string, options?: { reconcile?: boolean }): Promise<unknown> {
    return this.requireRuntime(accountId).syncMailbox(path, INITIAL_HEADER_LIMIT, options);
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

  /** The raw message of one conversation member, for an .eml export. */
  downloadSource(accountId: string, messageId: number): Promise<Buffer> {
    return this.requireRuntime(accountId).downloadSource(messageId);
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

  moveThread(
    accountId: string,
    threadId: number,
    target: string,
    sources?: string[],
  ): Promise<{ moved: number; target: string }> {
    return this.requireRuntime(accountId).moveThread(threadId, target, sources);
  }

  moveMessage(
    accountId: string,
    messageId: number,
    target: string,
  ): Promise<{ moved: number; target: string }> {
    return this.requireRuntime(accountId).moveMessage(messageId, target);
  }

  emptyMailbox(accountId: string, path: string): Promise<number> {
    return this.requireRuntime(accountId).emptyMailbox(path);
  }

  /** Creates a folder on the server, optionally under another folder. */
  createMailbox(
    accountId: string,
    name: string,
    parentPath?: string,
  ): Promise<MailboxRow> {
    return this.requireRuntime(accountId).createMailbox(name, parentPath);
  }

  /** Moves a folder on the server: under another folder, back up, or renamed. */
  moveMailbox(
    accountId: string,
    path: string,
    parentPath: string | null,
    newName?: string,
  ): Promise<MailboxRow> {
    return this.requireRuntime(accountId).moveMailbox(path, parentPath, newName);
  }

  /** Removes a folder from the server, with the mail in it. */
  deleteMailbox(accountId: string, path: string): Promise<void> {
    return this.requireRuntime(accountId).deleteMailbox(path);
  }

  /** Files the mail already in the inbox with the rules of the account. */
  applyRulesToInbox(accountId: string, ruleId?: string): Promise<{ filed: number }> {
    return this.requireRuntime(accountId).applyRulesToInbox(ruleId);
  }

  setAnswered(accountId: string, messageId: number): Promise<void> {
    return this.requireRuntime(accountId).setAnswered(messageId);
  }

  replyTo(accountId: string, messageId: number) {
    return this.requireRuntime(accountId).replyTo(messageId);
  }

  /**
   * Applies one action to many conversations, one after another. A
   * conversation that cannot be changed (its account is offline, the folder
   * is missing, the server refused) is reported on its own and the rest still
   * run, so a batch never fails as a whole because of one row.
   */
  async batchThreads(
    threadIds: number[],
    action: ThreadAction,
    options: { target?: string; sources?: string[] } = {},
  ): Promise<BatchThreadResult[]> {
    const results: BatchThreadResult[] = [];
    for (const threadId of threadIds) {
      const thread = getThreadRow(threadId);
      if (!thread) {
        results.push({ threadId, ok: false, error: { code: "thread.not_found" } });
        continue;
      }
      try {
        const runtime = this.requireRuntime(thread.account_id);
        switch (action) {
          case "archive":
          case "inbox":
          case "spam":
          case "trash":
            await runtime.moveThread(threadId, action, options.sources);
            break;
          case "notspam":
            await runtime.moveThread(threadId, "inbox", options.sources);
            break;
          case "move":
            if (!options.target) {
              throw new AppError("mailbox.target_required", undefined, RUNTIME_STATUS);
            }
            await runtime.moveThread(threadId, options.target, options.sources);
            break;
          case "delete":
            await runtime.deleteThread(threadId, { permanent: true });
            break;
          case "read":
          case "unread":
            await runtime.setThreadFlags(threadId, { isUnread: action === "unread" });
            break;
          case "star":
          case "unstar":
            await runtime.setThreadFlags(threadId, { isStarred: action === "star" });
            break;
          default:
            throw new AppError("thread.action_unsupported", undefined, RUNTIME_STATUS);
        }
        results.push({ threadId, ok: true });
      } catch (error) {
        results.push({ threadId, ok: false, error: toNotice(error) });
      }
    }
    return results;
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