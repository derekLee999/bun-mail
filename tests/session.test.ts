import { describe, expect, test } from "bun:test";
import {
  parseSelection,
  parseSnapshot,
  scrollSlotFor,
  type UiSnapshot,
} from "../web/src/lib/session.ts";

describe("session snapshot", () => {
  test("round-trips a mailbox selection with its scroll positions", () => {
    const snapshot: UiSnapshot = {
      selection: { kind: "mailbox", accountId: "acc", path: "INBOX/News", role: "custom" },
      threadId: 42,
      scroll: { sidebar: 120, list: 880, reader: 42 },
      savedAt: 1_700_000_000_000,
    };
    expect(parseSnapshot(JSON.stringify(snapshot))).toEqual(snapshot);
  });

  test("restores every selection kind", () => {
    expect(parseSelection({ kind: "unified" })).toEqual({ kind: "unified" });
    expect(parseSelection({ kind: "sent" })).toEqual({ kind: "sent" });
    expect(parseSelection({ kind: "account", accountId: "a" })).toEqual({
      kind: "account",
      accountId: "a",
    });
    expect(parseSelection({ kind: "flagged", accountId: "a" })).toEqual({
      kind: "flagged",
      accountId: "a",
    });
    expect(parseSelection({ kind: "mailbox", accountId: "a", path: "INBOX", role: "inbox" })).toEqual(
      { kind: "mailbox", accountId: "a", path: "INBOX", role: "inbox" },
    );
  });

  test("rejects malformed or stale shapes instead of breaking boot", () => {
    expect(parseSnapshot(null)).toBeNull();
    expect(parseSnapshot("not json")).toBeNull();
    expect(parseSnapshot("{}")).toBeNull();
    expect(parseSelection({ kind: "mailbox", accountId: "a", path: "INBOX" })).toBeNull();
    expect(parseSelection({ kind: "mailbox", accountId: "a", path: "INBOX", role: "bogus" })).toBeNull();
    expect(parseSelection({ kind: "account" })).toBeNull();
    expect(parseSelection(null)).toBeNull();
  });

  test("ignores an invalid thread id and scroll offsets", () => {
    const parsed = parseSnapshot(
      JSON.stringify({
        selection: { kind: "unified" },
        threadId: -3,
        scroll: { sidebar: -1, list: "lots", reader: 12.5 },
        savedAt: "yesterday",
      }),
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.threadId).toBeNull();
    expect(parsed?.scroll).toEqual({ sidebar: 0, list: 0, reader: 12.5 });
    expect(parsed?.savedAt).toBe(0);
  });

  test("maps the three scrollable panes to their slots", () => {
    expect(scrollSlotFor("thread-list")).toBe("list");
    expect(scrollSlotFor("sidebar-scroll")).toBe("sidebar");
    expect(scrollSlotFor("reader-scroll")).toBe("reader");
    expect(scrollSlotFor("thread-list is-loading")).toBe("list");
    expect(scrollSlotFor("reader")).toBeNull();
  });
});