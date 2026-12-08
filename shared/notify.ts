// Notification preferences shared by the Bun backend and the React UI.

/**
 * When the notification sound may play: from `start` to `end`. The code reads
 * the two clock times on its own:
 *
 * - `end` later than `start` is a window inside one day (06:00 → 18:00);
 * - `end` earlier than `start` crosses midnight (20:00 → 03:00 the next day);
 * - equal times are the whole day.
 *
 * The window only governs the sound, never the message banner.
 */
export interface SoundWindow {
  start: string;
  end: string;
}

export interface NotificationSettings {
  /** Show a system banner when new mail arrives. */
  notify: boolean;
  /** Play the notification sound for new mail, inside the sound window. */
  sound: boolean;
  soundWindow: SoundWindow;
  /** Show the unified inbox unread count on the Dock icon. */
  dockBadge: boolean;
}

/** Zero-length window: the sound plays at every time of the day. */
export const ALL_DAY_WINDOW: SoundWindow = { start: "00:00", end: "00:00" };

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  notify: true,
  sound: false,
  soundWindow: ALL_DAY_WINDOW,
  dockBadge: false,
};

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_MINUTES = 24 * 60;

export function isValidTime(value: unknown): value is string {
  return typeof value === "string" && TIME_PATTERN.test(value);
}

/** Minutes since midnight, or -1 for anything that is not `HH:MM`. */
export function timeToMinutes(value: string): number {
  const match = TIME_PATTERN.exec(value);
  if (!match) return -1;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Length of the window in minutes: 1440 for equal times, otherwise the
 * distance forward from the start to the end, wrapping around midnight.
 */
export function soundWindowMinutes(window: SoundWindow): number {
  const start = timeToMinutes(window.start);
  const end = timeToMinutes(window.end);
  if (start < 0 || end < 0) return -1;
  return (end - start + DAY_MINUTES) % DAY_MINUTES || DAY_MINUTES;
}

export type SoundWindowCheck =
  | { ok: true; value: SoundWindow }
  | { ok: false; code: string };

/** Both ends have to be real clock times; the pairing itself is always legal. */
export function validateSoundWindow(input: unknown): SoundWindowCheck {
  if (!input || typeof input !== "object") {
    return { ok: false, code: "notify.sound_window_invalid" };
  }
  const raw = input as Record<string, unknown>;
  if (!isValidTime(raw.start) || !isValidTime(raw.end)) {
    return { ok: false, code: "notify.sound_window_invalid" };
  }
  return { ok: true, value: { start: raw.start, end: raw.end } };
}

/** How the window reads on the settings page; the UI phrases it per language. */
export type SoundWindowShape =
  | { kind: "all-day" }
  | { kind: "same-day"; start: string; end: string }
  | { kind: "cross-day"; start: string; end: string };

/** Null when either end is not a clock time. */
export function soundWindowShape(window: SoundWindow): SoundWindowShape | null {
  if (!isValidTime(window.start) || !isValidTime(window.end)) return null;
  if (window.start === window.end) return { kind: "all-day" };
  if (timeToMinutes(window.end) > timeToMinutes(window.start)) {
    return { kind: "same-day", start: window.start, end: window.end };
  }
  return { kind: "cross-day", start: window.start, end: window.end };
}

/**
 * Reads a stored window: the current `{start, end}` shape and the first
 * release's `{mode, start, end, nextDay}` (whose next-day flag is already
 * implied by an end earlier than the start). Anything else falls back to the
 * whole day.
 */
function readStoredWindow(raw: unknown): SoundWindow {
  if (raw && typeof raw === "object") {
    const stored = raw as Record<string, unknown>;
    if (stored.mode === "all") return ALL_DAY_WINDOW;
    const check = validateSoundWindow({ start: stored.start, end: stored.end });
    if (check.ok) return check.value;
  }
  return ALL_DAY_WINDOW;
}

/** Lenient read of stored or untrusted values: anything invalid falls back. */
export function parseNotificationSettings(raw: unknown): NotificationSettings {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    notify: source.notify === undefined ? DEFAULT_NOTIFICATION_SETTINGS.notify : source.notify === true,
    sound: source.sound === undefined ? DEFAULT_NOTIFICATION_SETTINGS.sound : source.sound === true,
    soundWindow: readStoredWindow(source.soundWindow),
    dockBadge:
      source.dockBadge === undefined
        ? DEFAULT_NOTIFICATION_SETTINGS.dockBadge
        : source.dockBadge === true,
  };
}

/** Local-time membership; the start is inclusive and the end exclusive. */
export function isWithinSoundWindow(now: Date, window: SoundWindow): boolean {
  const start = timeToMinutes(window.start);
  const end = timeToMinutes(window.end);
  if (start < 0 || end < 0 || start === end) return true;
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (end > start) return minutes >= start && minutes < end;
  return minutes >= start || minutes < end;
}
