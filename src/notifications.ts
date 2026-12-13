import type { ErrorParams } from "../shared/errors.ts";
import { NO_SUBJECT_SENTINEL } from "../shared/types.ts";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  isWithinSoundWindow,
  parseNotificationSettings,
  validateSoundWindow,
  type NotificationSettings,
} from "../shared/notify.ts";
import { kvGet, kvSet, unifiedInboxUnreadCount, type MessageRow } from "./db/repo.ts";
import { AppError } from "./errors.ts";
import { t } from "./i18n.ts";

const KV_KEY = "notifications";

/** Line prefix the Tauri shell reads from the sidecar's stdout. */
const SHELL_LINE_PREFIX = "@@BUNMAIL-NOTIFY ";

/** Two accounts syncing at once must not stack the same sound. */
const SOUND_COOLDOWN_MS = 2_000;

const MAX_BODY_CHARS = 180;

export class NotificationSettingsError extends AppError {
  constructor(code: string, params?: ErrorParams) {
    super(code, params, 400);
    this.name = "NotificationSettingsError";
  }
}

export function getNotificationSettings(): NotificationSettings {
  const stored = kvGet(KV_KEY);
  if (!stored) return structuredClone(DEFAULT_NOTIFICATION_SETTINGS);
  try {
    return parseNotificationSettings(JSON.parse(stored));
  } catch {
    return structuredClone(DEFAULT_NOTIFICATION_SETTINGS);
  }
}

export function saveNotificationSettings(input: unknown): NotificationSettings {
  const raw = (input && typeof input === "object" ? input : null) as Record<
    string,
    unknown
  > | null;
  if (!raw) throw new NotificationSettingsError("notify.settings_invalid");
  if (typeof raw.notify !== "boolean" || typeof raw.sound !== "boolean") {
    throw new NotificationSettingsError("notify.flags_invalid");
  }
  const window = validateSoundWindow(raw.soundWindow);
  if (!window.ok) throw new NotificationSettingsError(window.code);
  const settings: NotificationSettings = {
    notify: raw.notify,
    sound: raw.sound,
    soundWindow: window.value,
    dockBadge: raw.dockBadge === true,
  };
  kvSet(KV_KEY, JSON.stringify(settings));
  return settings;
}

/** What the shell is asked to present: a banner, a sound, or both. */
export interface ShellNotification {
  title?: string;
  body?: string;
  sound: boolean;
}

/** The exact stdout line for one request; kept pure so it can be tested. */
export function shellNotificationLine(payload: ShellNotification): string {
  return `${SHELL_LINE_PREFIX}${JSON.stringify(payload)}\n`;
}

export function emitShellNotification(payload: ShellNotification): void {
  try {
    // The shell owns the banner (UNUserNotificationCenter) and the sound,
    // because a hidden webview cannot be relied on to still be running. A
    // closed pipe only means there is no shell listening.
    void Bun.write(Bun.stdout, shellNotificationLine(payload)).catch(() => {});
  } catch {
    // stdout is not writable; notifications are best effort.
  }
}

function senderLabel(row: MessageRow): string {
  return row.from_name?.trim() || row.from_address?.trim() || t("server.notify.unknownSender");
}

function subjectLabel(row: MessageRow): string {
  // Display only: the no-subject sentinel stored in SQLite is left as it is.
  const subject = row.subject?.trim();
  return !subject || subject === NO_SUBJECT_SENTINEL ? t("server.notify.noSubject") : subject;
}

function truncate(value: string): string {
  const text = value.replace(/[ \t]+/g, " ").trim();
  return text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS - 1)}…` : text;
}

/**
 * The request for mail that just arrived. The banner follows `notify` alone;
 * the sound additionally has to fall inside the sound window. `rows` are the
 * newest stored messages, newest first.
 */
export function buildNewMailNotification(
  rows: MessageRow[],
  added: number,
  settings: NotificationSettings,
  now: Date,
): ShellNotification | null {
  const sound = settings.sound && isWithinSoundWindow(now, settings.soundWindow);
  if (!settings.notify && !sound) return null;
  if (!settings.notify) return { sound };
  const newest = rows.slice(0, 3);
  if (added <= 1 && newest.length === 1) {
    const row = newest[0];
    const isCode = row.otp_code && row.otp_confidence >= 2;
    // A code is the whole point of the mail, and the banner is the one place
    // it can be read without switching back to the app.
    if (isCode) {
      return {
        title: senderLabel(row),
        body: truncate(`${subjectLabel(row)} · ${t("server.notify.otp", { code: row.otp_code! })}`),
        sound,
      };
    }
    const snippet = row.snippet?.replace(/\s+/g, " ").trim();
    const body = snippet ? `${subjectLabel(row)} — ${snippet}` : subjectLabel(row);
    return { title: senderLabel(row), body: truncate(body), sound };
  }
  const lines = newest.map((row) =>
    t("server.notify.summaryLine", { sender: senderLabel(row), subject: subjectLabel(row) }),
  );
  return {
    title: t("server.notify.newMailCount", { count: Math.max(added, newest.length) }),
    body: truncate(lines.join("\n")),
    sound,
  };
}

let lastSoundAt = 0;

/** Called by the sync runtime for mail that just arrived in an INBOX. */
export function notifyNewMail(rows: MessageRow[], added: number, now = new Date()): void {
  if (added <= 0) return;
  const notification = buildNewMailNotification(rows, added, getNotificationSettings(), now);
  if (!notification) return;
  const playSound = notification.sound && now.getTime() - lastSoundAt >= SOUND_COOLDOWN_MS;
  if (playSound) lastSoundAt = now.getTime();
  emitShellNotification({ ...notification, sound: playSound });
}

/** Banner plus sound, whatever the settings say, to check the OS permission. */
export function sendTestNotification(): void {
  emitShellNotification({ title: "Bun Mail", body: t("server.notify.test"), sound: true });
}

/** Second stdout line prefix the Tauri shell reads: the Dock icon's badge. */
const SHELL_BADGE_PREFIX = "@@BUNMAIL-BADGE ";

/** The exact stdout line for one badge update; kept pure so it can be tested. */
export function shellBadgeLine(count: number): string {
  return `${SHELL_BADGE_PREFIX}${JSON.stringify({ count })}\n`;
}

let lastBadgeCount = -1;

/**
 * Tells the shell what the Dock icon should show: the unified inbox unread
 * count when the badge is on, nothing when it is off. Only writes when the
 * number changed.
 */
export function refreshDockBadge(): void {
  const count = getNotificationSettings().dockBadge ? unifiedInboxUnreadCount() : 0;
  if (count === lastBadgeCount) return;
  lastBadgeCount = count;
  try {
    void Bun.write(Bun.stdout, shellBadgeLine(count)).catch(() => {});
  } catch {
    // stdout is not writable; the badge is best effort.
  }
}
