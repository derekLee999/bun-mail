import { describe, expect, test } from "bun:test";
import {
  batches,
  parseGooglePayload,
} from "../src/translate/google.ts";

describe("google translate payload", () => {
  test("reads one translation per repeated q field", () => {
    expect(
      parseGooglePayload([
        ["你好", "en"],
        ["世界", "en"],
      ]),
    ).toEqual(["你好", "世界"]);
  });

  test("accepts a nested single row", () => {
    expect(parseGooglePayload([[["你好", "en"]]])).toEqual(["你好"]);
  });

  test("splits large segment lists into bounded batches", () => {
    const segments = Array.from({ length: 45 }, (_, index) => `paragraph ${index}`);
    const result = batches(segments);
    expect(result).toHaveLength(2);
    expect(result[0].items).toHaveLength(40);
    expect(result[1].items).toHaveLength(5);
    expect(result[1].start).toBe(40);
  });
});