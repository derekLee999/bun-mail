import type { TranslateTarget } from "@shared/translate";
import { needsTranslation } from "./translate/language.ts";

/** Whitespace collapsed for display only; copy keeps the original text. */
export function collapseSpace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * A URL the whole selection spells out. Punctuation that a sentence puts
 * after a link is not part of it, and a bare domain gets an https scheme so
 * the shell can open it.
 */
export function selectedUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  const candidate = trimmed.replace(/[.,;:!?)\]}。，、；：！？]+$/, "");
  if (/^https?:\/\/[^\s]+$/i.test(candidate)) return candidate;
  if (/^www\.[^\s]+$/i.test(candidate)) return `https://${candidate}`;
  if (
    /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:\/[^\s]*)?$/i.test(candidate)
  ) {
    return `https://${candidate}`;
  }
  return null;
}

/** A safe external target for an anchor's href; only http(s) leaves the app. */
export function emailLinkTarget(href: string): string | null {
  const trimmed = href.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (/^www\.[^\s]+$/i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

/**
 * The URL behind a selection. Selecting the visible words of a link ("the
 * changelog") must open that link even though the text is not a URL, so the
 * anchor's href wins; a URL that was merely typed in the mail still counts.
 */
export function linkTargetForSelection(
  href: string | null,
  text: string,
): string | null {
  return (href ? emailLinkTarget(href) : null) ?? selectedUrl(text);
}

const EMAIL_LIKE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UPPER_TOKEN = /^[\p{Lu}\p{N}\p{P}\p{S}]+$/u;
// "K K A G L Q" is an OTP split for readability, not six words.
const UPPER_PHRASE = /^\p{Lu}[\p{Lu}\p{N}\p{P}\p{S}]*(?:\s+\p{Lu}[\p{Lu}\p{N}\p{P}\p{S}]*)+$/u;
const IDENTIFIER_SYMBOL = /[_/\\@#$%^&*=<>{}\[\]|]/;

/**
 * Codes, addresses and identifiers are copy material, not language. Sending
 * an OTP code to a translation service would leak it and produce nothing, so
 * such a selection never offers Translate. Explain stays available: an
 * acronym can still be worth explaining.
 */
export function looksLikeIdentifier(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (EMAIL_LIKE.test(trimmed)) return true;
  if (UPPER_PHRASE.test(trimmed)) return true;
  if (/\s/.test(trimmed)) return false;
  if (UPPER_TOKEN.test(trimmed)) return true;
  if (/\p{L}/u.test(trimmed) && /\p{N}/u.test(trimmed)) return true;
  return IDENTIFIER_SYMBOL.test(trimmed);
}

export type SelectionSecondary = "open" | "translate";

/**
 * The one action between Copy and Explain:
 *
 * - a link opens in the default browser;
 * - text still in the mail's original language translates, but only when the
 *   thread offers translation and the selection is not already in the target
 *   language (translating a translation back adds nothing).
 */
export function selectionSecondary(input: {
  url: string | null;
  text: string;
  /** The thread's translate button is offered for this mail. */
  translatable: boolean;
  target: TranslateTarget;
}): SelectionSecondary | null {
  if (input.url) return "open";
  if (
    input.translatable &&
    !looksLikeIdentifier(input.text) &&
    needsTranslation(input.text, input.target, 2)
  ) {
    return "translate";
  }
  return null;
}
