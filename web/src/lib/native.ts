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