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
  visible: boolean;
  minimized: boolean;
}

/**
 * Native truth about the shell window. The hidden-window memory reclaimer
 * lives in the Rust shell because a hidden page cannot run its own timers, so
 * the web layer also asks the shell instead of trusting `document.hidden`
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

/**
 * Tells the shell whether a reload would discard unsaved state (open composer
 * or modal). The shell skips its idle webview reload while this is set.
 */
export function setReloadGuard(busy: boolean): void {
  const invoke = tauriInvoke();
  if (!invoke) return;
  void Promise.resolve(invoke("set_reload_guard", { busy })).catch(() => {
    // The guard is best effort; the idle reload also waits for a day-long idle
    // window, so a failed call must not break the page.
  });
}