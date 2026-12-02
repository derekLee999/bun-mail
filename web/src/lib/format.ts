import type { Mailbox, Participant } from "@shared/types";

export function listDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  }
  const diffDays = (now.getTime() - date.getTime()) / 86_400_000;
  if (diffDays < 7 && diffDays >= 0) {
    return date.toLocaleDateString("zh-CN", { weekday: "short" });
  }
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
  }
  return date.toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
  });
}

export function fullDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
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

export function participantsLabel(people: Participant[], max = 3): string {
  if (!people.length) return "(未知发件人)";
  const labels = people.slice(0, max).map(personLabel);
  if (people.length > max) labels.push(`等 ${people.length} 人`);
  return labels.join("、");
}

export function subjectWithPrefix(subject: string): string {
  return subject || "(无主题)";
}
const ENGLISH_MAILBOX_NAMES: Record<string, string> = {
  "sent mail": "已发送",
  drafts: "草稿箱",
  spam: "垃圾邮件",
  trash: "已删除",
  starred: "星标邮件",
};

export function mailboxDisplayName(
  mailbox: Pick<Mailbox, "name" | "path" | "role">,
): string {
  if (mailbox.role === "inbox" || mailbox.path.toUpperCase() === "INBOX") {
    return "收件箱";
  }

  const name = mailbox.name.trim();
  const byName = ENGLISH_MAILBOX_NAMES[name.toLowerCase()];
  if (byName) return byName;

  const leaf = mailbox.path.split("/").pop()?.trim() ?? "";
  return ENGLISH_MAILBOX_NAMES[leaf.toLowerCase()] ?? mailbox.name;
}
