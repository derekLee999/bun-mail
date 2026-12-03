import {
  defaultTranslateTarget,
  isTranslateTarget,
  type TranslateTarget,
} from "@shared/translate";

const STORAGE_KEY = "bunmail.translateTarget";

export function loadTranslateTarget(): TranslateTarget {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isTranslateTarget(stored)) return stored;
  } catch {
    // localStorage may be unavailable; fall through to the system default.
  }
  const preferred =
    typeof navigator !== "undefined"
      ? navigator.languages?.length
        ? navigator.languages
        : [navigator.language]
      : [];
  return defaultTranslateTarget(preferred);
}

export function saveTranslateTarget(target: TranslateTarget): void {
  try {
    localStorage.setItem(STORAGE_KEY, target);
  } catch {
    // The session still uses the selected target even if it cannot persist.
  }
}