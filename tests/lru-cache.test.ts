import { describe, expect, test } from "bun:test";
import { ByteLruCache } from "../src/util/lru-cache.ts";

interface Item {
  data: Uint8Array;
}

function item(bytes: number): Item {
  return { data: new Uint8Array(bytes) };
}

const sizeOf = (value: Item) => value.data.byteLength;

describe("ByteLruCache", () => {
  test("evicts the least recently used entry when the byte budget is exceeded", () => {
    const cache = new ByteLruCache<Item>({ maxEntries: 10, maxBytes: 100, sizeOf });
    cache.set("a", item(40));
    cache.set("b", item(40));
    cache.set("c", item(40));

    expect(cache.size).toBe(2);
    expect(cache.has("a")).toBe(false);
    expect(cache.has("b")).toBe(true);
    expect(cache.has("c")).toBe(true);
    expect(cache.bytes).toBe(80);
  });

  test("reads refresh recency", () => {
    const cache = new ByteLruCache<Item>({ maxEntries: 10, maxBytes: 100, sizeOf });
    cache.set("a", item(40));
    cache.set("b", item(40));
    expect(cache.get("a")).toBeDefined();
    cache.set("c", item(40));

    // "b" is now the oldest and must be the evicted one.
    expect(cache.has("a")).toBe(true);
    expect(cache.has("b")).toBe(false);
    expect(cache.has("c")).toBe(true);
  });

  test("never stores an oversized value", () => {
    const cache = new ByteLruCache<Item>({
      maxEntries: 10,
      maxBytes: 100,
      maxEntryBytes: 50,
      sizeOf,
    });
    cache.set("big", item(80));
    expect(cache.size).toBe(0);
    expect(cache.bytes).toBe(0);
  });

  test("replacing a value keeps the byte accounting correct", () => {
    const cache = new ByteLruCache<Item>({ maxEntries: 10, maxBytes: 100, sizeOf });
    cache.set("a", item(40));
    cache.set("a", item(10));
    expect(cache.bytes).toBe(10);
    cache.set("b", item(40));
    cache.set("c", item(40));
    // 10 + 40 + 40 = 90 fits.
    expect(cache.size).toBe(3);
    cache.set("d", item(40));
    expect(cache.has("a")).toBe(false);
    expect(cache.bytes).toBe(80);
  });

  test("honours the entry-count cap as well", () => {
    const cache = new ByteLruCache<Item>({ maxEntries: 2, maxBytes: 1024, sizeOf });
    cache.set("a", item(1));
    cache.set("b", item(1));
    cache.set("c", item(1));
    expect(cache.size).toBe(2);
    expect(cache.has("a")).toBe(false);
  });

  test("supports null values (negative cache entries) and clear()", () => {
    const cache = new ByteLruCache<Item | null>({
      maxEntries: 4,
      maxBytes: 64,
      sizeOf: (value) => (value ? value.data.byteLength : 8),
    });
    cache.set("missing-icon", null);
    expect(cache.has("missing-icon")).toBe(true);
    expect(cache.get("missing-icon")).toBeNull();
    expect(cache.bytes).toBe(8);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.bytes).toBe(0);
  });

  test("get() returns undefined for a missing key and the value for a hit", () => {
    const cache = new ByteLruCache<Item>({ maxEntries: 2, maxBytes: 64, sizeOf });
    expect(cache.get("nope")).toBeUndefined();
    const value = item(4);
    cache.set("hit", value);
    expect(cache.get("hit")).toBe(value);
  });
});