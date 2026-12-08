import { describe, expect, test } from "bun:test";
import {
  CHUNK_MARKER,
  LINE_BUDGET,
  MAX_CHUNKS,
  addGenericPasswordLine,
  chunkAccount,
  decodeMainItem,
  planWrite,
  quoteArg,
  reassemble,
  sha256Hex,
} from "../src/auth/keychain-codec.ts";

const SERVICE = "com.bunmail.desktop";
const ACCOUNT = "user@example.com";

/** Deterministic pseudo-random bytes, so chunking is exercised on non-text data. */
function bytes(size: number): Buffer {
  const data = Buffer.alloc(size);
  let state = 0x1234abcd;
  for (let index = 0; index < size; index++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[index] = state >>> 24;
  }
  return data;
}

function lineBytes(account: string, data: Buffer): number {
  return Buffer.byteLength(addGenericPasswordLine(SERVICE, account, data));
}

/** A token document about as large as a real Microsoft login produces. */
function tokenDocument(accessBytes: number, refreshBytes: number): Buffer {
  const filler = (size: number, seed: string) => seed.repeat(Math.ceil(size / seed.length)).slice(0, size);
  return Buffer.from(
    JSON.stringify({
      accessToken: `eyJ0.${filler(accessBytes, "aB3xQ9kL7mN2pR5sT8vW1yZ4cD6fG0hJ")}.sig`,
      refreshToken: filler(refreshBytes, "1rE4fR6eS8hT0oK2eN4aM6uS8tR0iN2g"),
      expiresAt: 1_795_000_000_000,
      scope: "openid profile email offline_access https://outlook.office.com/IMAP.AccessAsUser.All",
      tokenType: "Bearer",
    }),
    "utf8",
  );
}

describe("security command line", () => {
  test("quotes arguments for the interactive tokenizer", () => {
    expect(quoteArg("a b")).toBe('"a b"');
    expect(quoteArg('a"b')).toBe('"a\\"b"');
    expect(quoteArg("a\\b")).toBe('"a\\\\b"');
    expect(quoteArg("")).toBe('""');
  });

  test("passes the secret as hex and names an explicit keychain last", () => {
    expect(addGenericPasswordLine(SERVICE, ACCOUNT, Buffer.from("pw"))).toBe(
      'add-generic-password -s "com.bunmail.desktop" -a "user@example.com" -U -X "7077"',
    );
    expect(addGenericPasswordLine(SERVICE, ACCOUNT, Buffer.from("pw"), "/tmp/a b.keychain")).toBe(
      'add-generic-password -s "com.bunmail.desktop" -a "user@example.com" -U -X "7077" "/tmp/a b.keychain"',
    );
    expect(addGenericPasswordLine(SERVICE, ACCOUNT, Buffer.alloc(0))).toEndWith('-X ""');
  });
});

describe("write plan", () => {
  test("keeps a small secret as one item with the exact bytes", () => {
    for (const size of [0, 1, 16, 100, 1000]) {
      const data = bytes(size);
      const plan = planWrite(SERVICE, ACCOUNT, data);
      expect(plan.chunks).toEqual([]);
      expect(plan.main.equals(data)).toBe(true);
    }
  });

  test("switches to chunks exactly when the line would exceed the budget", () => {
    let lastSingle = 0;
    for (let size = 1900; size <= 2000; size++) {
      const plan = planWrite(SERVICE, ACCOUNT, bytes(size));
      if (plan.chunks.length === 0) {
        lastSingle = size;
        expect(lineBytes(ACCOUNT, plan.main)).toBeLessThanOrEqual(LINE_BUDGET);
      }
    }
    expect(lastSingle).toBeGreaterThan(1900);
    const next = planWrite(SERVICE, ACCOUNT, bytes(lastSingle + 1));
    expect(next.chunks.length).toBeGreaterThan(0);
    expect(lineBytes(ACCOUNT, bytes(lastSingle + 1))).toBeGreaterThan(LINE_BUDGET);
  });

  test("chunks a large secret into lines that fit and reassemble exactly", () => {
    for (const size of [2000, 3500, 8000, 65536]) {
      const data = bytes(size);
      const plan = planWrite(SERVICE, ACCOUNT, data);
      expect(plan.chunks.length).toBeGreaterThan(0);
      plan.chunks.forEach((chunk, index) => {
        expect(lineBytes(chunkAccount(ACCOUNT, index), chunk)).toBeLessThanOrEqual(LINE_BUDGET);
        expect(chunk.toString("utf8")).toMatch(/^[A-Za-z0-9+/]*={0,2}$/);
      });

      const item = decodeMainItem(plan.main);
      expect(item).toEqual({
        kind: "chunks",
        marker: { chunks: plan.chunks.length, sha256: sha256Hex(data) },
      });
      if (item.kind !== "chunks") throw new Error("expected a chunk marker");
      const restored = reassemble(item.marker, plan.chunks);
      expect(restored?.equals(data)).toBe(true);
    }
  });

  test("splits a realistic token document but keeps a short one whole", () => {
    const large = tokenDocument(1800, 1300);
    expect(large.length).toBeGreaterThan(3000);
    const largePlan = planWrite(SERVICE, `oauth:${ACCOUNT}`, large);
    expect(largePlan.chunks.length).toBeGreaterThan(1);

    const small = tokenDocument(400, 300);
    const smallPlan = planWrite(SERVICE, `oauth:${ACCOUNT}`, small);
    expect(smallPlan.chunks).toEqual([]);
    expect(smallPlan.main.equals(small)).toBe(true);
  });

  test("accounts for an explicit keychain path in the budget", () => {
    const keychain = "/var/folders/a-very-long-temporary-directory-path/Bun Mail-test.keychain";
    const data = bytes(2500);
    const plan = planWrite(SERVICE, ACCOUNT, data, keychain);
    expect(plan.chunks.length).toBeGreaterThan(0);
    plan.chunks.forEach((chunk, index) => {
      const line = addGenericPasswordLine(SERVICE, chunkAccount(ACCOUNT, index), chunk, keychain);
      expect(Buffer.byteLength(line)).toBeLessThanOrEqual(LINE_BUDGET);
    });
  });

  test("refuses secrets that could never fit", () => {
    expect(() => planWrite(SERVICE, "x".repeat(LINE_BUDGET), bytes(10))).toThrow(
      "keychain.account_too_long",
    );
    expect(() => planWrite(SERVICE, ACCOUNT, Buffer.alloc(16 * 1024 * 1024))).toThrow(
      "keychain.credential_too_large",
    );
    expect(MAX_CHUNKS).toBeGreaterThan(0);
  });
});

describe("main item decoding", () => {
  test("treats anything without the marker as the secret itself", () => {
    const password = Buffer.from("app-password-1234", "utf8");
    expect(decodeMainItem(password)).toEqual({ kind: "secret", data: password });
    const token = tokenDocument(400, 300);
    expect(decodeMainItem(token)).toEqual({ kind: "secret", data: token });
  });

  test("reads a well-formed marker", () => {
    const marker = { chunks: 3, sha256: "a".repeat(64) };
    const item = decodeMainItem(Buffer.from(`${CHUNK_MARKER}${JSON.stringify(marker)}`, "utf8"));
    expect(item).toEqual({ kind: "chunks", marker });
  });

  test("reports a damaged marker instead of returning it as a secret", () => {
    const damaged = [
      `${CHUNK_MARKER}{`,
      `${CHUNK_MARKER}{"chunks":0,"sha256":"${"a".repeat(64)}"}`,
      `${CHUNK_MARKER}{"chunks":1.5,"sha256":"${"a".repeat(64)}"}`,
      `${CHUNK_MARKER}{"chunks":${MAX_CHUNKS + 1},"sha256":"${"a".repeat(64)}"}`,
      `${CHUNK_MARKER}{"chunks":2,"sha256":"short"}`,
      `${CHUNK_MARKER}{"chunks":2}`,
      CHUNK_MARKER,
    ];
    for (const text of damaged) {
      expect(decodeMainItem(Buffer.from(text, "utf8"))).toEqual({ kind: "corrupt" });
    }
  });
});

describe("reassembly", () => {
  const data = bytes(5000);
  const plan = planWrite(SERVICE, ACCOUNT, data);
  const item = decodeMainItem(plan.main);
  if (item.kind !== "chunks") throw new Error("expected a chunk marker");
  const { marker } = item;

  test("rejects missing, extra or tampered parts", () => {
    expect(reassemble(marker, [...plan.chunks.slice(0, -1), null])).toBeNull();
    expect(reassemble(marker, [...plan.chunks, plan.chunks[0] ?? null])).toBeNull();
    expect(reassemble(marker, plan.chunks.slice(0, -1))).toBeNull();
    const tampered = plan.chunks.map((chunk, index) =>
      index === 0 ? Buffer.from(chunk.toString("utf8").replace(/^./, "Z"), "utf8") : chunk,
    );
    expect(reassemble(marker, tampered)).toBeNull();
  });
});
