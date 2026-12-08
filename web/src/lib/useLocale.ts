import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@shared/i18n/index.ts";
import { applyLocalePreference } from "../i18n.ts";
import {
  loadLocalePreference,
  saveLocalePreference,
  type LocalePreference,
} from "./locale.ts";

/** The language the UI is rendering in right now. */
export function useCurrentLocale(): Locale {
  const { i18n } = useTranslation();
  return isLocale(i18n.language) ? i18n.language : DEFAULT_LOCALE;
}

/** Owns the language preference for the app shell, like `useThemePreference`. */
export function useLocalePreference() {
  const [preference, setPreference] = useState<LocalePreference>(loadLocalePreference);

  useEffect(() => {
    applyLocalePreference(preference);
  }, [preference]);

  const changeLocalePreference = useCallback((next: LocalePreference) => {
    saveLocalePreference(next);
    setPreference(next);
  }, []);

  return { localePreference: preference, changeLocalePreference };
}
