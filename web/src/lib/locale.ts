import i18next from "i18next";
import { DEFAULT_LOCALE, isLocale, resolveLocale, type Locale } from "@shared/i18n/index.ts";

/** What the user picked in Settings: follow the system, or a fixed language. */
export type LocalePreference = "system" | Locale;

export const LOCALE_STORAGE_KEY = "bunmail.locale";

/**
 * The choices in Settings → General → Basics. A language is listed under its
 * own name; "follow the system" is phrased in the current language.
 */
export const LOCALE_OPTIONS: Array<{
  value: LocalePreference;
  labelKey?: string;
  label?: string;
}> = [
  { value: "system", labelKey: "settings.language.system" },
  { value: "zh-CN", label: "简体中文" },
  { value: "en", label: "English" },
];

export function loadLocalePreference(): LocalePreference {
  try {
    const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored === "system" || isLocale(stored)) return stored;
  } catch {
    // Storage can be unavailable (private mode, quota); fall back to system.
  }
  return "system";
}

export function saveLocalePreference(preference: LocalePreference): void {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, preference);
  } catch {
    // The preference still applies for this session.
  }
}

/** The system's preferred language, mapped onto a language we ship. */
export function systemLocale(): Locale {
  if (typeof navigator === "undefined") return DEFAULT_LOCALE;
  const preferred = navigator.languages?.length ? navigator.languages : [navigator.language];
  return resolveLocale(preferred);
}

export function activeLocale(
  preference: LocalePreference = loadLocalePreference(),
): Locale {
  return preference === "system" ? systemLocale() : preference;
}

/**
 * The language the UI is in right now, for event handlers and callbacks that
 * must not capture the language of the render they were created in.
 */
export function currentLocale(): Locale {
  return isLocale(i18next.language) ? i18next.language : DEFAULT_LOCALE;
}
