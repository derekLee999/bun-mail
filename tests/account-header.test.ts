import { describe, expect, test } from "bun:test";
import { resolveAccountHeaderClick } from "../web/src/lib/account-header.ts";

const accountId = "acc-1";

describe("account header clicks", () => {
  test("a single click records the pre-click state and expands", () => {
    const collapsed = resolveAccountHeaderClick(null, 1, accountId, false);
    expect(collapsed.collapse).toBe(false);
    expect(collapsed.gesture).toEqual({ accountId, wasExpanded: false });

    const expanded = resolveAccountHeaderClick(null, 1, accountId, true);
    expect(expanded.collapse).toBe(false);
    expect(expanded.gesture).toEqual({ accountId, wasExpanded: true });
  });

  test("double-clicking an expanded account collapses it", () => {
    const first = resolveAccountHeaderClick(null, 1, accountId, true);
    expect(first.collapse).toBe(false);

    const second = resolveAccountHeaderClick(first.gesture, 2, accountId, true);
    expect(second.collapse).toBe(true);
    expect(second.gesture).toBeNull();
  });

  test("double-clicking a collapsed account leaves it expanded", () => {
    const first = resolveAccountHeaderClick(null, 1, accountId, false);
    expect(first.collapse).toBe(false);

    // The first click already expanded the account.
    const second = resolveAccountHeaderClick(first.gesture, 2, accountId, true);
    expect(second.collapse).toBe(false);
    expect(second.gesture).toEqual({ accountId, wasExpanded: true });
  });

  test("a second click on another account starts a fresh gesture", () => {
    const first = resolveAccountHeaderClick(null, 1, accountId, true);
    const second = resolveAccountHeaderClick(first.gesture, 2, "acc-2", true);
    expect(second.collapse).toBe(false);
    expect(second.gesture).toEqual({ accountId: "acc-2", wasExpanded: true });
  });

  test("a click after a completed double-click expands again", () => {
    const first = resolveAccountHeaderClick(null, 1, accountId, true);
    const second = resolveAccountHeaderClick(first.gesture, 2, accountId, true);
    const third = resolveAccountHeaderClick(second.gesture, 1, accountId, false);
    expect(third.collapse).toBe(false);
    expect(third.gesture).toEqual({ accountId, wasExpanded: false });
  });
});