// The folders of an account as the tree the mail server holds. The path of a
// folder says where it sits: "工作/合同" is the folder "合同" below "工作".

import type { Mailbox } from "@shared/types";

/** One folder of an account and the folders below it. */
export interface FolderNode {
  box: Mailbox;
  children: FolderNode[];
}

/** The roles that stay where they are and cannot be filed away. */
export const FIXED_FOLDER_ROLES = ["inbox", "sent", "drafts"] as const;

/** The order the folders of an account are shown in. */
export const MAILBOX_ROLE_ORDER = [
  "inbox",
  "sent",
  "drafts",
  "archive",
  "spam",
  "trash",
  "all",
  "custom",
] as const;

/** Whether this folder is one of the fixed ones. */
export function isFixedFolder(box: Mailbox): boolean {
  return FIXED_FOLDER_ROLES.includes(box.role as (typeof FIXED_FOLDER_ROLES)[number]);
}

/**
 * The folders of an account as a tree. A folder whose parent is not in the
 * list stands on its own, so nothing is lost when the server lists a child
 * without its parent.
 */
export function buildFolderTree(mailboxes: readonly Mailbox[]): FolderNode[] {
  const delimiter = mailboxes[0]?.delimiter || "/";
  const paths = new Set(mailboxes.map((box) => box.path));
  const byParent = new Map<string, Mailbox[]>();
  for (const box of mailboxes) {
    const index = box.path.lastIndexOf(delimiter);
    const parent = index < 0 ? "" : box.path.slice(0, index);
    const key = parent && paths.has(parent) ? parent : "";
    const list = byParent.get(key) ?? [];
    list.push(box);
    byParent.set(key, list);
  }
  const build = (parent: string): FolderNode[] =>
    (byParent.get(parent) ?? []).map((box) => ({
      box,
      children: build(box.path),
    }));
  return build("");
}

/** The folders of the tree that have no folder above them. */
export function topLevelFolders(nodes: readonly FolderNode[]): FolderNode[] {
  return nodes.filter((node) => node.children.length === 0);
}

/** The path a folder sits at, as the server writes it. */
export function parentPathOf(path: string, delimiter = "/"): string {
  const index = path.lastIndexOf(delimiter);
  return index < 0 ? "" : path.slice(0, index);
}

/**
 * The folders of an account for the "Move to…" list: the folders that can be
 * picked, and the folders that sit below another one. Every folder of the
 * server can be picked, the ones below a folder simply show under it.
 */
export function moveFolderSections(mailboxes: readonly Mailbox[]): {
  folders: Mailbox[];
  nested: Array<{ parent: Mailbox; folders: Mailbox[] }>;
} {
  const folders: Mailbox[] = [];
  const nested: Array<{ parent: Mailbox; folders: Mailbox[] }> = [];
  for (const node of buildFolderTree(mailboxes)) {
    if (node.children.length === 0) {
      folders.push(node.box);
      continue;
    }
    nested.push({
      parent: node.box,
      folders: node.children.map((child) => child.box),
    });
  }
  return { folders, nested };
}

/** The folders of an account in the order they are shown. */
export function sortMailboxes(mailboxes: readonly Mailbox[]): Mailbox[] {
  return [...mailboxes].sort((a, b) => {
    const rank =
      MAILBOX_ROLE_ORDER.indexOf(a.role as (typeof MAILBOX_ROLE_ORDER)[number]) -
      MAILBOX_ROLE_ORDER.indexOf(b.role as (typeof MAILBOX_ROLE_ORDER)[number]);
    return rank !== 0 ? rank : a.name.localeCompare(b.name);
  });
}
