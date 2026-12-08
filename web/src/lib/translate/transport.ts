import i18next from "i18next";
import type { TranslateFormat, TranslateTarget } from "@shared/translate";
import { api } from "../../api.ts";

/**
 * Send one batch to the local Bun service. The service caches paragraphs, so
 * toggling a thread back and forth does not hit the provider again.
 */
export async function requestSegments(
  segments: readonly string[],
  target: TranslateTarget,
  format: TranslateFormat,
): Promise<string[]> {
  if (segments.length === 0) return [];
  const { translations } = await api.translate({
    target,
    segments: [...segments],
    format,
  });
  if (!Array.isArray(translations) || translations.length !== segments.length) {
    throw new Error(i18next.t("reader.translate.segmentMismatch"));
  }
  return translations;
}