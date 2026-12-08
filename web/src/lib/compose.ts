// Small browser-side helpers shared by the composer and the reply flow.

import i18next from "i18next";
import type { Locale } from "@shared/i18n/index.ts";
import type { Participant } from "@shared/types";
import { fullDate, joinNames, NO_SUBJECT_SENTINEL, personLabel } from "./format.ts";
import { fixedT } from "./i18n-fixed.ts";

export interface Recipient {
  address: string;
}

const EMAIL_PATTERN =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export function isValidEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_PATTERN.test(value);
}

/**
 * Parse what the user typed into the recipient input. Splits on commas,
 * semicolons and newlines, strips an optional `Name <address>` wrapper and
 * reports invalid tokens so the UI can keep them visible.
 */
export function parseAddressInput(raw: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const token of raw.split(/[,;\n\r]+/)) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const angle = trimmed.match(/<([^<>]+)>/);
    const address = (angle ? angle[1] : trimmed).trim().toLowerCase();
    if (!isValidEmail(address)) {
      invalid.push(trimmed);
      continue;
    }
    if (seen.has(address)) continue;
    seen.add(address);
    valid.push(address);
  }
  return { valid, invalid };
}

export function recipientsFrom(input: string | string[] | undefined | null): Recipient[] {
  if (!input) return [];
  const source = Array.isArray(input) ? input.join(",") : input;
  return parseAddressInput(source).valid.map((address) => ({ address }));
}

export function uniqueRecipients(people: Recipient[]): Recipient[] {
  const seen = new Set<string>();
  const out: Recipient[] = [];
  for (const person of people) {
    const address = person.address.toLowerCase();
    if (!address || seen.has(address)) continue;
    seen.add(address);
    out.push({ address });
  }
  return out;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Convert a plain-text seed (reply quote, pasted text) into editor HTML. */
export function textToHtml(text: string): string {
  if (!text) return "";
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((paragraph) => {
      const lines = paragraph.split("\n").map((line) => escapeHtml(line)).join("<br>");
      return `<p>${lines || "<br>"}</p>`;
    })
    .join("");
}

/**
 * Turn signature HTML back into the plain text the settings editor shows.
 * Only the subset `textToHtml` produces is handled: paragraphs, line breaks
 * and the five escaped entities.
 */
export function htmlToText(html: string): string {
  if (!html) return "";
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>\s*<p[^>]*>/gi, "\n\n")
    .replace(/<\/?p[^>]*>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function htmlIsEmpty(html: string): boolean {
  if (!html.trim()) return true;
  const host = document.createElement("div");
  host.innerHTML = html;
  if (host.querySelector("img, video, audio, hr, table")) return false;
  return !(host.textContent ?? "").replace(/\u00a0/g, " ").trim();
}

/**
 * Whether the body holds anything the user wrote. Two blocks do not count:
 * the signature the composer inserts on its own, and the quoted original a
 * reply starts with (the "… wrote:" header plus the block right after it).
 * A blockquote the user made with the toolbar has no such header and stays.
 */
export function bodyHasContentWithoutSignature(html: string): boolean {
  if (!html.trim()) return false;
  const host = document.createElement("div");
  host.innerHTML = html;
  host.querySelectorAll("[data-bunmail-signature]").forEach((node) => node.remove());
  host.querySelectorAll(".bunmail-quote-header").forEach((header) => {
    // Read the sibling before detaching the header: once it is out of the
    // tree it no longer has one.
    const quote = header.nextElementSibling;
    header.remove();
    if (quote?.tagName === "BLOCKQUOTE") quote.remove();
  });
  return !htmlIsEmpty(host.innerHTML);
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return "0 B";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error(i18next.t("composer.readFileFailed")));
    reader.readAsDataURL(file);
  });
}

export async function fileToBase64(file: File): Promise<string> {
  const dataUrl = await readFileAsDataUrl(file);
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : "";
}

/** How the composer was opened from a message: reply, reply all or forward. */
export type ComposeMode = "reply" | "all" | "forward";

/** The addressing fields the recipient rules read from one message. */
export interface ReplySource {
  from: Participant;
  to: Participant[];
  cc: Participant[];
  /** Parsed Reply-To header; empty when the message has none. */
  replyTo?: Participant[];
}

/** Lower-cased, de-duplicated addresses in the order they were given. */
function addressList(people: Participant[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const person of people ?? []) {
    const address = person.address.trim().toLowerCase();
    if (!address || seen.has(address)) continue;
    seen.add(address);
    out.push(address);
  }
  return out;
}

/**
 * Who a reply / reply all / forward starts with.
 *
 * "Own addresses" is every configured account, not just the sender's: a
 * message can be addressed to an alias of another account. A Reply-To header
 * wins over From unless the sender is the user themself, in which case the
 * reply goes back to the first original recipient.
 *
 * - reply: To only.
 * - reply all: To as for a reply, Cc = original To + Cc minus To minus own.
 * - forward: nothing, the user types the recipients.
 */
export function replyRecipients(
  message: ReplySource,
  ownAddresses: string[],
  mode: ComposeMode,
): { to: string[]; cc: string[] } {
  if (mode === "forward") return { to: [], cc: [] };

  const own = new Set(ownAddresses.map((address) => address.trim().toLowerCase()));
  const from = message.from.address.trim().toLowerCase();
  const senderIsSelf = own.has(from);
  const replyTo = addressList(message.replyTo);
  const originalTo = addressList(message.to);
  let to: string[];
  if (replyTo.length && !senderIsSelf) {
    to = replyTo;
  } else if (senderIsSelf) {
    // Replying to your own message goes back to whoever you wrote to.
    to = originalTo.length ? [originalTo[0]] : [from];
  } else {
    to = [from];
  }

  if (mode === "reply") return { to, cc: [] };

  const toSet = new Set(to);
  const cc = [...addressList(message.to), ...addressList(message.cc)].filter(
    (address) => !toSet.has(address) && !own.has(address),
  );
  return { to, cc };
}

/**
 * Subject for a reply or a forward. A reply keeps a subject that already
 * starts with "Re:"; a forward leaves "Re:", "Fwd:" and "Fw:" alone instead
 * of stacking a second prefix on top.
 */
export function replySubject(subject: string, mode: ComposeMode): string {
  const trimmed = subject.trimStart();
  if (mode === "forward") {
    return /^(?:re|fwd|fw):/i.test(trimmed) ? subject : `Fwd: ${subject}`;
  }
  return /^re:/i.test(trimmed) ? subject : `Re: ${subject}`;
}

/** The fields a forward quotes above the original text. */
export interface ForwardQuoteSource {
  from: Participant;
  to: Participant[];
  subject: string;
  dateSent: string | null;
  dateReceived: string;
}

/**
 * The forwarded-message header block, one entry per line, in the language the
 * UI is in when the forward is started. App joins the lines with `<br>` inside
 * the `bunmail-quote-header` paragraph, so the block and the quote after it do
 * not count as text the user wrote.
 */
export function forwardQuoteLines(message: ForwardQuoteSource, locale: Locale): string[] {
  const t = fixedT(locale);
  const subject =
    message.subject && message.subject !== NO_SUBJECT_SENTINEL
      ? message.subject
      : t("mail.noSubject");
  return [
    t("mail.forward.header"),
    t("mail.forward.from", {
      name: personLabel(message.from),
      address: message.from.address,
    }),
    t("mail.forward.date", { date: fullDate(message.dateSent || message.dateReceived, locale) }),
    t("mail.forward.subject", { subject }),
    t("mail.forward.to", {
      list: joinNames(message.to.map(personLabel), locale) || t("mail.none"),
    }),
  ];
}

export function normalizeLink(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (/^(https?:|mailto:|tel:)/i.test(value)) {
    try {
      const url = new URL(value);
      if (/^(javascript|data|vbscript):/i.test(url.protocol)) return null;
      return value;
    } catch {
      return null;
    }
  }
  if (/^www\./i.test(value)) return `https://${value}`;
  if (/^[^\s/@]+\.[^\s/]+/.test(value)) return `https://${value}`;
  return null;
}