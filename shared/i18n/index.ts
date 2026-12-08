// UI languages shared by the React app, the Bun sidecar and the Rust shell.

export const SUPPORTED_LOCALES = ["zh-CN", "en"] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

/** Used before the web layer reports the system language, and for an empty list. */
export const DEFAULT_LOCALE: Locale = "zh-CN";

export function isLocale(value: unknown): value is Locale {
  return (
    typeof value === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(value)
  );
}

/**
 * Picks the UI language from a preferred-language list (`navigator.languages`,
 * `NSLocale.preferredLanguages`). The first supported language wins, so a Mac
 * set to [日本語, 中文] gets Chinese. Traditional Chinese falls into
 * Simplified Chinese because that is the only Chinese we ship. A list without
 * any supported language falls back to English; an empty list keeps the
 * default.
 */
export function resolveLocale(preferred: readonly string[] | null | undefined): Locale {
  const tags = (preferred ?? [])
    .map((value) => String(value ?? "").trim().toLowerCase())
    .filter(Boolean);
  for (const tag of tags) {
    if (tag.startsWith("zh")) return "zh-CN";
    if (tag.startsWith("en")) return "en";
  }
  return tags.length ? "en" : DEFAULT_LOCALE;
}
