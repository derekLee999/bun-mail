import { describe, expect, test } from "bun:test";
import type { ImapFlow } from "imapflow";
import type { MessageRow } from "../src/db/repo.ts";
import { fetchPreview, fetchPreviews } from "../src/imap/sync.ts";

/** What the server holds per UID: the raw bytes of a part, or "nil" for a part it lacks. */
type Parts = Record<number, Record<string, string | "nil">>;

function row(id: number, uid: number): MessageRow {
  return { id, uid } as MessageRow;
}

/** Answers like a server does and records what was asked for. */
function fakeClient(
  parts: Parts,
  options: { refuseBatch?: (key: string) => boolean } = {},
) {
  const batches: Array<{ key: string; uids: number[] }> = [];
  const singles: Array<{ key: string; uid: number }> = [];
  const answer = (uid: number, key: string) => {
    const bodyParts = new Map<string, Buffer>();
    const value = parts[uid]?.[key];
    // imapflow answers with the section name in lower case, and stores NIL
    // as false for a part the message does not have.
    const answered = key.toLowerCase();
    if (value === "nil") bodyParts.set(answered, false as unknown as Buffer);
    else if (value !== undefined) bodyParts.set(answered, Buffer.from(value));
    return { uid, bodyParts };
  };
  const client = {
    fetchAll: async (range: number[], query: { bodyParts: Array<{ key: string }> }) => {
      const key = query.bodyParts[0]!.key;
      batches.push({ key, uids: [...range] });
      if (options.refuseBatch?.(key)) throw new Error("BAD Invalid body section specifier");
      return range.map((uid) => answer(uid, key));
    },
    fetchOne: async (uid: number, query: { bodyParts: Array<{ key: string }> }) => {
      const key = query.bodyParts[0]!.key;
      singles.push({ key, uid });
      return answer(uid, key);
    },
  } as unknown as ImapFlow;
  return { client, batches, singles };
}

describe("batched list previews", () => {
  test("one fetch per part covers the whole group", async () => {
    const { client, batches, singles } = fakeClient({
      11: { "1": "first message" },
      12: { "1": "second message" },
      13: { "1": "third message" },
    });

    const previews = await fetchPreviews(client, [row(1, 11), row(2, 12), row(3, 13)]);

    expect([...previews]).toEqual([
      [1, "first message"],
      [2, "second message"],
      [3, "third message"],
    ]);
    expect(batches).toEqual([{ key: "1", uids: [11, 12, 13] }]);
    expect(singles).toEqual([]);
  });

  test("only the messages without a preview move on to the next part", async () => {
    const { client, batches } = fakeClient({
      11: { "1": "plain body" },
      // Part "1" holds nothing usable here; the leaf does.
      12: { "1": "   ", "1.1": "leaf text" },
      13: { "1": "nil", "1.1": "nil", TEXT: "whole text" },
      14: { "1": "nil", "1.1": "nil", TEXT: "nil" },
    });

    const previews = await fetchPreviews(client, [row(1, 11), row(2, 12), row(3, 13), row(4, 14)]);

    expect(previews.get(1)).toBe("plain body");
    expect(previews.get(2)).toBe("leaf text");
    expect(previews.get(3)).toBe("whole text");
    expect(previews.has(4)).toBe(false);
    expect(batches).toEqual([
      { key: "1", uids: [11, 12, 13, 14] },
      { key: "1.1", uids: [12, 13, 14] },
      { key: "TEXT", uids: [13, 14] },
    ]);
  });

  test("the last-resort part is read under the lower-case name the server answers with", async () => {
    // The request asks for "TEXT"; imapflow answers with "text". Reading the
    // answer under the requested name would drop it on every server.
    const { client, batches } = fakeClient({
      11: { "1": "nil", "1.1": "nil", TEXT: "whole text" },
    });

    const previews = await fetchPreviews(client, [row(1, 11)]);

    expect(previews.get(1)).toBe("whole text");
    expect(batches.map((batch) => batch.key)).toEqual(["1", "1.1", "TEXT"]);
  });

  test("a server that refuses a batch falls back to single fetches", async () => {
    const { client, batches, singles } = fakeClient(
      {
        11: { "1": "first" },
        12: { "1": "nil", "1.1": "second" },
      },
      { refuseBatch: (key) => key === "1" },
    );

    const previews = await fetchPreviews(client, [row(1, 11), row(2, 12)]);

    expect(previews.get(1)).toBe("first");
    expect(previews.get(2)).toBe("second");
    expect(batches.map((batch) => batch.key)).toEqual(["1", "1.1"]);
    expect(singles).toEqual([
      { key: "1", uid: 11 },
      { key: "1", uid: 12 },
    ]);
  });

  test("a single message that refuses its part still loses only itself", async () => {
    const { client, singles } = fakeClient(
      {
        11: { "1": "nil", "1.1": "nil", TEXT: "nil" },
        12: { "1": "kept" },
      },
      { refuseBatch: () => true },
    );

    const previews = await fetchPreviews(client, [row(1, 11), row(2, 12)]);

    expect(previews.has(1)).toBe(false);
    expect(previews.get(2)).toBe("kept");
    // Three parts for the message without text, one for the other.
    expect(singles).toEqual([
      { key: "1", uid: 11 },
      { key: "1", uid: 12 },
      { key: "1.1", uid: 11 },
      { key: "TEXT", uid: 11 },
    ]);
  });

  test("a large group is split into chunks that cover every message once", async () => {
    const rows = Array.from({ length: 120 }, (_, index) => row(index + 1, 1000 + index));
    const parts: Parts = {};
    for (const item of rows) parts[item.uid] = { "1": `body ${item.uid}` };
    const { client, batches } = fakeClient(parts);

    const previews = await fetchPreviews(client, rows);

    expect(previews.size).toBe(120);
    expect(batches.length).toBe(3);
    expect(batches.every((batch) => batch.uids.length <= 50)).toBe(true);
    expect(batches.flatMap((batch) => batch.uids)).toEqual(rows.map((item) => item.uid));
  });

  test("an empty group asks the server for nothing", async () => {
    const { client, batches, singles } = fakeClient({});

    expect((await fetchPreviews(client, [])).size).toBe(0);
    expect(batches).toEqual([]);
    expect(singles).toEqual([]);
  });

  test("one message still reads the same way", async () => {
    const withText = fakeClient({ 11: { "1": "only message" } });
    expect(await fetchPreview(withText.client, row(1, 11))).toBe("only message");
    expect(withText.batches).toEqual([{ key: "1", uids: [11] }]);

    const withoutText = fakeClient({ 12: { "1": "nil", "1.1": "nil", TEXT: "nil" } });
    expect(await fetchPreview(withoutText.client, row(2, 12))).toBe("");
  });
});
