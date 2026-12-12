import { describe, expect, test } from "bun:test";
import type { Mailbox } from "../shared/types.ts";
import {
  buildFolderTree,
  isFixedFolder,
  moveFolderSections,
  parentPathOf,
  sortMailboxes,
} from "../web/src/lib/folder-tree.ts";

function box(path: string, role: Mailbox["role"] = "custom"): Mailbox {
  return {
    accountId: "acc-1",
    path,
    name: path.split("/").pop() ?? path,
    role,
    delimiter: "/",
    subscribed: true,
  };
}

describe("the folders of an account", () => {
  test("a folder below another one is a child of it", () => {
    const tree = buildFolderTree([
      box("INBOX", "inbox"),
      box("工作"),
      box("工作/合同"),
      box("账单"),
    ]);
    expect(tree.map((node) => node.box.path)).toEqual(["INBOX", "工作", "账单"]);
    expect(tree[1]?.children.map((node) => node.box.path)).toEqual(["工作/合同"]);
  });

  test("a child whose parent is not on the server stands on its own", () => {
    const tree = buildFolderTree([box("工作/合同")]);
    expect(tree.map((node) => node.box.path)).toEqual(["工作/合同"]);
  });

  test("the fixed folders are the inbox, the sent mail and the drafts", () => {
    expect(isFixedFolder(box("INBOX", "inbox"))).toBe(true);
    expect(isFixedFolder(box("Sent", "sent"))).toBe(true);
    expect(isFixedFolder(box("Drafts", "drafts"))).toBe(true);
    expect(isFixedFolder(box("工作", "custom"))).toBe(false);
    expect(isFixedFolder(box("Trash", "trash"))).toBe(false);
  });

  test("the folders are shown in the order of their role", () => {
    const sorted = sortMailboxes([
      box("账单", "custom"),
      box("Trash", "trash"),
      box("INBOX", "inbox"),
      box("Spam", "spam"),
    ]);
    expect(sorted.map((item) => item.role)).toEqual([
      "inbox",
      "spam",
      "trash",
      "custom",
    ]);
  });

  test("the folder a folder sits under is read from its path", () => {
    expect(parentPathOf("工作/合同")).toBe("工作");
    expect(parentPathOf("账单")).toBe("");
  });

  test("the move list keeps the folders below another one under it", () => {
    const sections = moveFolderSections([
      box("工作"),
      box("工作/合同"),
      box("工作/报价"),
      box("账单"),
    ]);
    expect(sections.folders.map((item) => item.path)).toEqual(["账单"]);
    expect(sections.nested).toHaveLength(1);
    expect(sections.nested[0]?.parent.path).toBe("工作");
    expect(sections.nested[0]?.folders.map((item) => item.path)).toEqual([
      "工作/合同",
      "工作/报价",
    ]);
  });
});
