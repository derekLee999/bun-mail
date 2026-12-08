import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { DEFAULT_LOCALE, type Locale } from "@shared/i18n/index.ts";
import { resources } from "@shared/i18n/resources.ts";
import { api } from "./api.ts";
import { activeLocale, type LocalePreference } from "./lib/locale.ts";
import { tauriInvoke } from "./lib/native.ts";

void i18next.use(initReactI18next).init({
  resources,
  lng: activeLocale(),
  fallbackLng: DEFAULT_LOCALE,
  interpolation: { escapeValue: false },
  initAsync: false,
  returnNull: false,
});

export const i18n = i18next;

/**
 * Puts one preference in effect everywhere it is needed: the React tree, the
 * document language, the sidecar's own texts and the shell's file panels. The
 * shell's menu is built once at launch, so it follows on the next start.
 */
export function applyLocalePreference(preference: LocalePreference): Locale {
  const locale = activeLocale(preference);
  if (i18next.language !== locale) void i18next.changeLanguage(locale);
  document.documentElement.lang = locale;
  void api.setLocale(locale).catch(() => {
    // The UI is already in the right language; the sidecar catches up on the
    // next report.
  });
  const invoke = tauriInvoke();
  if (invoke) {
    void Promise.resolve(invoke("set_app_locale", { locale })).catch(() => {});
  }
  return locale;
}
