import type { MailboxRole } from "@shared/types";

export type Selection =
  | { kind: "unified" }
  | { kind: "account"; accountId: string }
  | { kind: "mailbox"; accountId: string; path: string; role: MailboxRole }
  | { kind: "flagged"; accountId: string }
  | { kind: "sent" };

export function sameSelection(a: Selection, b: Selection): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "account" && b.kind === "account") return a.accountId === b.accountId;
  if (a.kind === "mailbox" && b.kind === "mailbox") {
    return a.accountId === b.accountId && a.path === b.path;
  }
  if (a.kind === "flagged" && b.kind === "flagged") {
    return a.accountId === b.accountId;
  }
  return true;
}