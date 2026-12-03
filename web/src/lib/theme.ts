/**
 * Appearance preference: light, dark, or follow the macOS system setting.
 *
 * The resolved theme is written to `<html data-theme="light|dark">`; CSS keys
 * every dark rule off that attribute, so switching is instant and does not
 * depend on media queries. The same preference is pushed to the native shell
 * so window vibrancy, the menu bar and traffic lights match the content.
 */

import { tauriInvoke } from "./native.ts";

export type ThemePreference = "light" | "dark" | "system";

export type ResolvedTheme = "light" | "dark";

export interface ThemeOption {
  value: ThemePreference;
  label: string;
  description: string;
  icon: string;
}

export const THEME_OPTIONS: ThemeOption[] = [
  { value: "light", label: "浅色", description: "始终使用浅色外观", icon: "sun" },
  { value: "dark", label: "深色", description: "始终使用深色外观", icon: "moon" },
  { value: "system", label: "跟随系统", description: "随 macOS 外观自动切换", icon: "monitor" },
];

const STORAGE_KEY = "bunmail.theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

export function loadThemePreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") {
      return stored;
    }
  } catch {
    // Storage can be unavailable (private mode, quota); fall back to system.
  }
  return "system";
}

export function saveThemePreference(preference: ThemePreference): void {
  try {
    localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // The preference still applies for this session.
  }
}

export function systemPrefersDark(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(DARK_QUERY).matches
  );
}

export function resolveThemePreference(preference: ThemePreference): ResolvedTheme {
  if (preference === "system") return systemPrefersDark() ? "dark" : "light";
  return preference;
}

/** Paint the resolved theme and keep the native shell in sync. */
export function applyThemePreference(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveThemePreference(preference);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;

  const invoke = tauriInvoke();
  if (invoke) {
    void invoke("set_app_theme", {
      theme: preference === "system" ? null : preference,
    }).catch(() => {
      // The web layer still renders correctly if the shell call fails.
    });
  }
  return resolved;
}

/** Subscribe to OS appearance changes; returns an unsubscribe function. */
export function watchSystemTheme(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const media = window.matchMedia(DARK_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}