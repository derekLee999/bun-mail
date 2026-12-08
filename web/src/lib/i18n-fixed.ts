import i18next, { type TFunction } from "i18next";
import type { Locale } from "@shared/i18n/index.ts";

const cache = new Map<Locale, TFunction>();

/**
 * `t` bound to one language, whatever the app's current language is, so pure
 * helpers can take the locale as a parameter instead of reading global state.
 */
export function fixedT(locale: Locale): TFunction {
  let bound = cache.get(locale);
  if (!bound) {
    bound = i18next.getFixedT(locale);
    cache.set(locale, bound);
  }
  return bound;
}
