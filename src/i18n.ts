/**
 * Server-side language for the few texts the sidecar itself produces: new-mail
 * banners, the `[image]` placeholder of a plain-text body, the default backup
 * file name and the name of an Archive folder created on the server.
 *
 * Everything else the API returns is a code the UI translates, so this is not a
 * request-scoped language: the web layer reports the resolved language once at
 * startup and again whenever the user changes it, and the value is persisted in
 * `locale.json` next to the database. The Rust shell reads the same file at
 * launch to build its menu.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import i18next from "i18next";
import { DEFAULT_LOCALE, isLocale, type Locale } from "../shared/i18n/index.ts";
import { resources } from "../shared/i18n/resources.ts";
import { DATA_DIR } from "./config.ts";

export const LOCALE_FILE = join(DATA_DIR, "locale.json");

function readLocaleFile(): Locale {
  try {
    if (!existsSync(LOCALE_FILE)) return DEFAULT_LOCALE;
    const parsed = JSON.parse(readFileSync(LOCALE_FILE, "utf8")) as { locale?: unknown };
    return isLocale(parsed.locale) ? parsed.locale : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

let current: Locale = readLocaleFile();

const instance = i18next.createInstance();
instance.init({
  resources,
  lng: current,
  fallbackLng: DEFAULT_LOCALE,
  interpolation: { escapeValue: false },
  initAsync: false,
});

/** The language the sidecar phrases its own texts in. */
export function serverLocale(): Locale {
  return current;
}

export function setServerLocale(locale: Locale): void {
  current = locale;
  void instance.changeLanguage(locale);
  mkdirSync(DATA_DIR, { recursive: true });
  // Written beside the target and renamed, so a crash never leaves a
  // half-written file for the shell to read at the next launch.
  const tempPath = `${LOCALE_FILE}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify({ locale })}\n`, "utf8");
  renameSync(tempPath, LOCALE_FILE);
}

/** Translate one key in the server language. */
export function t(key: string, params?: Record<string, unknown>): string {
  return (params ? instance.t(key, params) : instance.t(key)) as string;
}
