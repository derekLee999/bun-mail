/**
 * Minimal access to the Tauri runtime.
 *
 * The desktop shell exposes `window.__TAURI_INTERNALS__`; the same bundle also
 * runs in a plain browser during development, so every caller has a web
 * fallback instead of importing the Tauri JS API as a dependency.
 */

interface TauriInternals {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

export type TauriInvoke = TauriInternals["invoke"];

export function isTauri(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window ||
      window.location.protocol === "tauri:" ||
      window.location.hostname === "tauri.localhost")
  );
}

export function tauriInvoke(): TauriInvoke | null {
  if (!isTauri()) return null;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals })
    .__TAURI_INTERNALS__;
  return typeof internals?.invoke === "function" ? internals.invoke.bind(internals) : null;
}

export interface ShellVisibility {
  /** The window is ordered in (even if another app covers it). */
  visible: boolean;
  minimized: boolean;
  /** The app is frontmost. */
  active: boolean;
  /** None of the window is on screen. */
  occluded: boolean;
  /**
   * The window is actually being used: visible, not minimized, app active and
   * not occluded. A window left open behind another app is not in use.
   */
  inUse: boolean;
}

/**
 * Native truth about the shell window. The background-window memory reclaimer
 * lives in the Rust shell because a background page cannot run its own timers,
 * so the web layer also asks the shell instead of trusting `document.hidden`
 * alone. Returns null in a plain browser (Vite development).
 */
export async function shellVisibility(): Promise<ShellVisibility | null> {
  const invoke = tauriInvoke();
  if (!invoke) return null;
  try {
    return (await invoke("shell_visibility")) as ShellVisibility;
  } catch {
    return null;
  }
}

const reloadGuardSources = new Set<string>();
/** The last value the shell accepted, or null when the next state must be sent. */
let lastReloadGuardSent: boolean | null = null;
let guardSendInFlight = false;
let guardSendPending = false;
let guardSendAttempt = 0;
let guardRetryTimer: ReturnType<typeof setTimeout> | null = null;
const RELOAD_GUARD_RETRY_MS = [500, 1_000, 2_000];

function pushReloadGuard(): void {
  guardSendPending = true;
  void pumpReloadGuard();
}

/**
 * Sends the guard one call at a time and retries a failed call with a short
 * backoff. A state change while a call is in flight becomes the next value,
 * so the shell can never end up with an older busy flag winning the race.
 */
async function pumpReloadGuard(): Promise<void> {
  if (guardSendInFlight) return;
  const invoke = tauriInvoke();
  if (!invoke) {
    guardSendPending = false;
    return;
  }
  guardSendInFlight = true;
  try {
    while (guardSendPending) {
      guardSendPending = false;
      const busy = reloadGuardSources.size > 0;
      if (busy === lastReloadGuardSent) {
        guardSendAttempt = 0;
        continue;
      }
      if (guardRetryTimer !== null) {
        clearTimeout(guardRetryTimer);
        guardRetryTimer = null;
      }
      try {
        await invoke("set_reload_guard", { busy });
        lastReloadGuardSent = busy;
        guardSendAttempt = 0;
      } catch {
        // If the guard changed while the call was failing, send the new value
        // at once instead of retrying the one that is already stale.
        const desired = reloadGuardSources.size > 0;
        if (desired !== busy) {
          guardSendPending = true;
          guardSendAttempt = 0;
          continue;
        }
        lastReloadGuardSent = null;
        if (guardSendAttempt >= RELOAD_GUARD_RETRY_MS.length) {
          // Bounded retries; a later guard change starts a fresh sequence.
          guardSendAttempt = 0;
          guardSendPending = false;
          break;
        }
        const wait = RELOAD_GUARD_RETRY_MS[guardSendAttempt]!;
        guardSendAttempt += 1;
        await new Promise<void>((resolve) => {
          guardRetryTimer = setTimeout(() => {
            guardRetryTimer = null;
            resolve();
          }, wait);
        });
        guardSendPending = true;
      }
    }
  } finally {
    guardSendInFlight = false;
    if (guardSendPending) void pumpReloadGuard();
  }
}

/**
 * Marks one source of unsaved state as busy. Several parts of the UI can hold
 * the reload back independently (the app's modals and the reader's image
 * viewer); the shell only reloads when every source has released its guard.
 */
export function setReloadGuardSource(source: string, busy: boolean): void {
  if (busy) {
    reloadGuardSources.add(source);
  } else {
    reloadGuardSources.delete(source);
  }
  pushReloadGuard();
}

/**
 * Tells the shell whether a reload would discard unsaved state (open composer
 * or modal). The shell skips its idle webview reload while this is set.
 */
export function setReloadGuard(busy: boolean): void {
  setReloadGuardSource("app", busy);
}

/**
 * Asks macOS for permission to show notification banners. Safe to call on
 * every launch: after the first answer macOS remembers the choice.
 */
export function requestNotificationPermission(): void {
  const invoke = tauriInvoke();
  if (!invoke) return;
  void Promise.resolve(invoke("request_notification_permission")).catch(() => {
    // The settings page still shows the switch; the shell falls back to
    // asking on the first banner.
  });
}

/**
 * "granted" | "denied" | "not-determined" | "unknown" | "unsupported", or
 * null outside the shell.
 */
export async function notificationPermissionState(): Promise<string | null> {
  const invoke = tauriInvoke();
  if (!invoke) return null;
  try {
    return (await invoke("notification_permission_state")) as string;
  } catch {
    return null;
  }
}

/**
 * "enabled" | "disabled" | "unknown" | "unsupported", or null outside the
 * shell: whether macOS draws the Dock badge. Notifications can be allowed
 * while the separate "Badge application icon" switch is off.
 */
export async function notificationBadgeState(): Promise<string | null> {
  const invoke = tauriInvoke();
  if (!invoke) return null;
  try {
    return (await invoke("notification_badge_state")) as string;
  } catch {
    return null;
  }
}
export interface SavedEmlFile {
  name: string;
  path: string;
  size: number;
}

/**
 * The save panel for one exported message. Returns null when the user
 * cancelled, and null in a plain browser (the caller downloads instead).
 */
export async function saveEmlFile(
  defaultName: string,
  contentBase64: string,
): Promise<SavedEmlFile | null> {
  const invoke = tauriInvoke();
  if (!invoke) return null;
  return (await invoke("save_eml_file", {
    defaultName,
    content: contentBase64,
  })) as SavedEmlFile | null;
}

/** One folder for a multi-message export; null when cancelled or in a browser. */
export async function pickEmlFolder(): Promise<string | null> {
  const invoke = tauriInvoke();
  if (!invoke) return null;
  return ((await invoke("pick_eml_folder")) as string | null) ?? null;
}

/** Writes one message into the folder the user chose. */
export async function writeEmlFile(
  folder: string,
  name: string,
  contentBase64: string,
): Promise<SavedEmlFile> {
  const invoke = tauriInvoke();
  if (!invoke) throw new Error("eml export needs the desktop shell");
  return (await invoke("write_eml_file", {
    folder,
    name,
    content: contentBase64,
  })) as SavedEmlFile;
}
