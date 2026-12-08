import { describe, expect, test } from "bun:test";
import i18next from "i18next";
import type { Mailbox } from "../shared/types.ts";
import { noticeText } from "../web/src/lib/errors.ts";
import type { Selection } from "../web/src/types.ts";
import {
  batchSummary,
  batchToast,
  listActionRequest,
  moveFolderOptions,
  moveSources,
  viewFolderPaths,
} from "../web/src/lib/thread-actions.ts";

function box(
  accountId: string,
  path: string,
  role: Mailbox["role"],
  name = path,
): Mailbox {
  return {
    accountId,
    path,
    name,
    role,
    delimiter: "/",
    subscribed: true,
  };
}

const mailboxes = [
  box("a", "INBOX", "inbox"),
  box("a", "Sent", "sent"),
  box("a", "Drafts", "drafts"),
  box("a", "Archive", "archive"),
  box("a", "Junk", "spam"),
  box("a", "Trash", "trash"),
  box("a", "Work/Plans", "custom", "Plans"),
  box("a", "Work/Notes", "custom", "Notes"),
  box("b", "INBOX", "inbox"),
  box("b", "[Gmail]/All Mail", "all"),
];

const unified: Selection = { kind: "unified" };
const accountInbox: Selection = { kind: "account", accountId: "a" };
const folder: Selection = { kind: "mailbox", accountId: "a", path: "Junk", role: "spam" };
const flagged: Selection = { kind: "flagged", accountId: "a" };
const sent: Selection = { kind: "sent" };

describe("move sources", () => {
  test("a folder view moves that folder's copies", () => {
    expect(moveSources(folder, "")).toEqual(["Junk"]);
  });

  test("the unified inbox and an account inbox move the inbox copies", () => {
    expect(moveSources(unified, "")).toEqual(["inbox"]);
    expect(moveSources(accountInbox, "")).toEqual(["inbox"]);
  });

  test("search, sent and flagged views move every copy", () => {
    expect(moveSources(flagged, "")).toBeUndefined();
    expect(moveSources(sent, "")).toBeUndefined();
    expect(moveSources(unified, " 发票 ")).toBeUndefined();
    expect(moveSources(folder, "发票")).toBeUndefined();
  });
});

describe("move targets", () => {
  test("offers the account's folders without Drafts", () => {
    const options = moveFolderOptions(mailboxes, "a");
    expect(options.map((item) => item.path)).toEqual([
      "INBOX",
      "Sent",
      "Archive",
      "Junk",
      "Trash",
      "Work/Notes",
      "Work/Plans",
    ]);
  });

  test("leaves out the folders the messages are already in", () => {
    const options = moveFolderOptions(mailboxes, "a", ["INBOX", "Trash"]);
    expect(options.map((item) => item.path)).not.toContain("INBOX");
    expect(options.map((item) => item.path)).not.toContain("Trash");
    expect(options.map((item) => item.path)).toContain("Archive");
  });

  test("keeps accounts apart", () => {
    expect(moveFolderOptions(mailboxes, "b").map((item) => item.path)).toEqual([
      "INBOX",
      "[Gmail]/All Mail",
    ]);
    expect(moveFolderOptions(mailboxes, "missing")).toEqual([]);
  });
});

describe("folders the open view shows", () => {
  test("a folder view excludes that folder for its own account only", () => {
    expect(viewFolderPaths(mailboxes, "a", folder, "")).toEqual(["Junk"]);
    expect(viewFolderPaths(mailboxes, "b", folder, "")).toEqual([]);
  });

  test("an inbox view excludes the account's inbox", () => {
    expect(viewFolderPaths(mailboxes, "a", unified, "")).toEqual(["INBOX"]);
    expect(viewFolderPaths(mailboxes, "b", accountInbox, "")).toEqual(["INBOX"]);
  });

  test("search, sent and flagged views exclude nothing", () => {
    expect(viewFolderPaths(mailboxes, "a", flagged, "")).toEqual([]);
    expect(viewFolderPaths(mailboxes, "a", sent, "")).toEqual([]);
    expect(viewFolderPaths(mailboxes, "a", unified, "发票")).toEqual([]);
  });
});

describe("list actions", () => {
  test("each action maps to one batch request", () => {
    expect(listActionRequest("archive")).toEqual({ action: "archive" });
    expect(listActionRequest("spam")).toEqual({ action: "spam" });
    expect(listActionRequest("notspam")).toEqual({ action: "notspam" });
    expect(listActionRequest("restore")).toEqual({ action: "inbox" });
    expect(listActionRequest("read")).toEqual({ action: "read" });
    expect(listActionRequest("unread")).toEqual({ action: "unread" });
    expect(listActionRequest("star")).toEqual({ action: "star" });
  });

  test("a move needs a folder", () => {
    expect(listActionRequest("move", { target: "Archive" })).toEqual({
      action: "move",
      target: "Archive",
    });
    expect(listActionRequest("move")).toBeNull();
  });

  test("delete moves to Trash, except in the Trash folder", () => {
    expect(listActionRequest("delete")).toEqual({ action: "trash" });
    expect(listActionRequest("delete", { trashMode: true })).toEqual({ action: "delete" });
  });
});

describe("batch outcome", () => {
  test("counts what changed and what failed", () => {
    expect(
      batchSummary([
        { threadId: 1, ok: true },
        { threadId: 2, ok: false, error: { code: "thread.not_found" } },
        { threadId: 3, ok: true },
      ]),
    ).toEqual({
      ok: 2,
      failed: 1,
      firstError: noticeText({ code: "thread.not_found" }) ?? undefined,
    });
  });

  test("a failure without a notice still reports one", () => {
    const summary = batchSummary([{ threadId: 1, ok: false }]);
    expect(summary.firstError).toBe(i18next.t("list.batch.unknownError"));
  });

  test("the toast names the first failure when there is one", () => {
    const error = noticeText({ code: "mailbox.not_found" });
    expect(
      batchToast(
        batchSummary([
          { threadId: 1, ok: false, error: { code: "mailbox.not_found" } },
          { threadId: 2, ok: false, error: { code: "internal", message: "其他" } },
        ]),
      ),
    ).toBe(i18next.t("list.batch.failed", { count: 2, error }));
  });

  test("the toast counts the conversations that changed", () => {
    expect(batchToast(batchSummary([{ threadId: 1, ok: true }, { threadId: 2, ok: true }]))).toBe(
      "已完成 2 项操作",
    );
    expect(batchToast(batchSummary([]))).toBe("已完成 0 项操作");
  });
});
