import { describe, expect, test } from "bun:test";
import {
  pruneSelection,
  rangeIds,
  toggleSelection,
} from "../web/src/lib/selection.ts";

// The list shows newest first: 9, 8, 7, ...
const order = [9, 8, 7, 6, 5];

describe("toggling one row", () => {
  test("adds a row that is not selected and removes one that is", () => {
    const first = toggleSelection(new Set(), 8);
    expect([...first]).toEqual([8]);
    const second = toggleSelection(first, 8);
    expect([...second]).toEqual([]);
  });

  test("leaves the other rows alone and never mutates the input", () => {
    const current = new Set([9, 5]);
    const next = toggleSelection(current, 7);
    expect([...next].sort()).toEqual([5, 7, 9]);
    expect([...current]).toEqual([9, 5]);
  });
});

describe("selecting a range", () => {
  test("covers the anchor and the target, in list order", () => {
    expect(rangeIds(order, 9, 6)).toEqual([9, 8, 7, 6]);
  });

  test("works upwards as well", () => {
    expect(rangeIds(order, 6, 9)).toEqual([9, 8, 7, 6]);
  });

  test("a range of one row is just that row", () => {
    expect(rangeIds(order, 7, 7)).toEqual([7]);
  });

  test("without an anchor only the target is selected", () => {
    expect(rangeIds(order, null, 7)).toEqual([7]);
  });

  test("an anchor that left the list only selects the target", () => {
    expect(rangeIds(order, 42, 7)).toEqual([7]);
  });

  test("a target that is not in the list selects nothing", () => {
    expect(rangeIds(order, 9, 42)).toEqual([]);
    expect(rangeIds([], 9, 9)).toEqual([]);
  });
});

describe("pruning after a refresh", () => {
  test("drops rows that are gone", () => {
    const next = pruneSelection(new Set([9, 7, 5]), [9, 7]);
    expect([...next]).toEqual([9, 7]);
  });

  test("keeps the same set when every row is still there", () => {
    const current = new Set([9, 5]);
    expect(pruneSelection(current, order)).toBe(current);
  });

  test("an empty selection stays the same set", () => {
    const current = new Set<number>();
    expect(pruneSelection(current, order)).toBe(current);
  });
});
