import type { Locale } from "@shared/i18n/index.ts";
import { NO_SUBJECT_SENTINEL, type Mailbox, type MailboxRole, type Participant } from "@shared/types";
import { fixedT } from "./i18n-fixed.ts";

export { NO_SUBJECT_SENTINEL };

/**
 * Formatting the same shape over and over is common: every thread row shows a
 * date, and the reader shows one per message. Building an `Intl` object costs
 * about 80 times more than using a ready one, so the objects are built once
 * per locale and kept.
 */
const listFormatters = new Map<Locale, Intl.ListFormat>();
const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function listFormatter(locale: Locale): Intl.ListFormat {
  let formatter = listFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.ListFormat(locale, { style: "long", type: "conjunction" });
    listFormatters.set(locale, formatter);
  }
  return formatter;
}

/** One formatter per locale and date shape; the key names the shape. */
function dateFormatter(locale: Locale, shape: string, options: Intl.DateTimeFormatOptions) {
  const key = `${locale}|${shape}`;
  let formatter = dateFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    dateFormatters.set(key, formatter);
  }
  return formatter;
}

export function listDate(iso: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return dateFormatter(locale, "time", {
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  }
  const diffDays = (now.getTime() - date.getTime()) / 86_400_000;
  if (diffDays < 7 && diffDays >= 0) {
    return dateFormatter(locale, "weekday", { weekday: "short" }).format(date);
  }
  if (date.getFullYear() === now.getFullYear()) {
    return dateFormatter(locale, "monthday", { month: "numeric", day: "numeric" }).format(date);
  }
  return dateFormatter(locale, "ymd", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).format(date);
}

export function fullDate(iso: string | null | undefined, locale: Locale): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return dateFormatter(locale, "full", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function personLabel(person: Participant): string {
  const name = person.name?.trim();
  if (name) return name;
  return person.address.split("@")[0] || person.address;
}

export function initialsFor(person: Participant): string {
  const source = (person.name?.trim() || person.address || "?").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

/** Names in a list: Chinese enumeration commas, an English list otherwise. */
export function joinNames(labels: string[], locale: Locale): string {
  if (locale === "zh-CN") return labels.join("、");
  return listFormatter(locale).format(labels);
}

export function participantsLabel(people: Participant[], max = 3, locale: Locale): string {
  const t = fixedT(locale);
  if (!people.length) return t("common.participants.unknown");
  const labels = people.slice(0, max).map(personLabel);
  if (people.length > max) {
    labels.push(
      t("common.participants.more", { count: people.length - max, total: people.length }),
    );
  }
  return joinNames(labels, locale);
}

/** The subject as the UI shows it; the stored sentinel never reaches the user. */
export function subjectWithPrefix(subject: string, locale: Locale): string {
  return !subject || subject === NO_SUBJECT_SENTINEL
    ? fixedT(locale)("common.noSubject")
    : subject;
}

// Special folders are translated by role rather than by name, because IMAP
// servers don't agree on the names: QQ returns "Sent Messages", "Junk" and
// "Deleted Messages" while Gmail returns "Sent Mail", "Spam" and "Trash".
// Only the Chinese UI does this; English shows the server's own name.
const ROLE_MAILBOX_NAMES: Partial<Record<MailboxRole, string>> = {
  sent: "已发送",
  drafts: "草稿箱",
  spam: "垃圾邮件",
  trash: "已删除",
};

// Fallback for servers whose special folder didn't map to a role (for example
// a localized path that role detection doesn't know); this keeps the sidebar
// consistent instead of showing the raw English folder name.
const ENGLISH_MAILBOX_NAMES: Record<string, string> = {
  sent: "已发送",
  "sent mail": "已发送",
  "sent messages": "已发送",
  "sent items": "已发送",
  draft: "草稿箱",
  drafts: "草稿箱",
  spam: "垃圾邮件",
  junk: "垃圾邮件",
  "junk email": "垃圾邮件",
  "junk e-mail": "垃圾邮件",
  trash: "已删除",
  deleted: "已删除",
  "deleted messages": "已删除",
  "deleted items": "已删除",
  bin: "已删除",
  starred: "星标邮件",
};

export function mailboxDisplayName(
  mailbox: Pick<Mailbox, "name" | "path" | "role">,
  locale: Locale,
): string {
  // English follows the server: whatever the folder is called there is what
  // the sidebar shows.
  if (locale === "en") return mailbox.name.trim() || mailbox.path;

  if (mailbox.role === "inbox" || mailbox.path.toUpperCase() === "INBOX") {
    return "收件箱";
  }

  const byRole = ROLE_MAILBOX_NAMES[mailbox.role];
  if (byRole) return byRole;

  const name = mailbox.name.trim();
  const byName = ENGLISH_MAILBOX_NAMES[name.toLowerCase()];
  if (byName) return byName;

  const leaf = mailbox.path.split("/").pop()?.trim() ?? "";
  return ENGLISH_MAILBOX_NAMES[leaf.toLowerCase()] ?? mailbox.name;
}
