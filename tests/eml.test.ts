import { describe, expect, test } from "bun:test";
import { NO_SUBJECT_SENTINEL } from "../shared/types.ts";
import { emlFilename, uniqueFileName } from "../src/util.ts";
import { capSelection } from "../web/src/lib/selection.ts";
import { runEmlExport, type EmlSink } from "../web/src/lib/eml.ts";

const date = "2026-12-13T10:31:00";

describe("eml file names", () => {
  test("carry the local date and time, then the subject", () => {
    const name = emlFilename("KKAGLQ is your Gravatar code", date, 42);
    expect(name).toMatch(/^\d{4}-\d{2}-\d{2} \d{4} KKAGLQ is your Gravatar code\.eml$/);
  });

  test("replace what macOS refuses in a name", () => {
    expect(emlFilename("Re: a/b\\c*d?e", date, 42)).toContain("Re a b c d e");
    expect(emlFilename("Re: a/b", date, 42)).not.toContain("/");
  });

  test("drop the no-subject sentinel and fall back to mail", () => {
    expect(emlFilename(NO_SUBJECT_SENTINEL, date, 42)).toMatch(/ mail\.eml$/);
    expect(emlFilename("   ", date, 42)).toMatch(/ mail\.eml$/);
  });

  test("keep the name short enough for Finder", () => {
    const name = emlFilename("长".repeat(300), date, 42);
    expect(name.length).toBeLessThan(110);
  });

  test("fall back to the uid when the date is unusable", () => {
    expect(emlFilename("hello", null, 77)).toMatch(/^77 hello\.eml$/);
    expect(emlFilename("hello", "not a date", 78)).toMatch(/^78 hello\.eml$/);
  });
});

describe("unique file names", () => {
  test("never hand out the same name twice", () => {
    const taken = new Set<string>();
    expect(uniqueFileName("code.eml", taken)).toBe("code.eml");
    expect(uniqueFileName("code.eml", taken)).toBe("code (2).eml");
    expect(uniqueFileName("code.eml", taken)).toBe("code (3).eml");
  });

  test("leave a different name alone", () => {
    const taken = new Set<string>(["a.eml"]);
    expect(uniqueFileName("b.eml", taken)).toBe("b.eml");
  });
});

describe("the fifty-conversation ceiling", () => {
  test("a short range passes through untouched", () => {
    const fitted = capSelection([1, 2, 3], 50);
    expect(fitted.ids).toEqual([1, 2, 3]);
    expect(fitted.dropped).toBe(0);
  });

  test("a long range stops at the ceiling, in list order", () => {
    const order = Array.from({ length: 60 }, (_, index) => index + 1);
    const fitted = capSelection(order, 50);
    expect(fitted.ids).toHaveLength(50);
    expect(fitted.ids[0]).toBe(1);
    expect(fitted.ids[49]).toBe(50);
    expect(fitted.dropped).toBe(10);
  });

  test("a conversation costs one slot however many messages it holds", () => {
    // The helper only sees ids: no message count can shrink the ceiling.
    expect(capSelection([1, 2, 3], 3).dropped).toBe(0);
    expect(capSelection([1, 2, 3, 4], 3).dropped).toBe(1);
  });
});

describe("the export loop", () => {
  const entries = [
    { messageId: 1, filename: "a.eml" },
    { messageId: 2, filename: "b.eml" },
    { messageId: 3, filename: "c.eml" },
  ];
  const payload = (id: number) => ({ filename: `${id}.eml`, contentBase64: "eA==" });

  /** Records what the loop asked the shell to do. */
  function sink(options: { folder?: string | null } = {}) {
    const written: string[] = [];
    return {
      written,
      saveOne: async (item: { filename: string }) => {
        written.push(item.filename);
        return true;
      },
      pickFolder: async () => (options.folder === undefined ? "/tmp" : options.folder),
      writeOne: async (_folder: string, item: { filename: string }) => {
        written.push(item.filename);
      },
    };
  }

  test("one message goes through the save panel", async () => {
    const spy = sink();
    const result = await runEmlExport([entries[0]], async (id) => payload(id), spy);
    expect(result).toEqual({ saved: 1, failed: 0, cancelled: false });
    expect(spy.written).toEqual(["1.eml"]);
  });

  test("several messages ask for one folder and keep going after a failure", async () => {
    const spy = sink();
    const result = await runEmlExport(
      entries,
      async (id) => {
        if (id === 2) throw new Error("offline");
        return payload(id);
      },
      spy,
    );
    expect(result).toEqual({ saved: 2, failed: 1, cancelled: false });
    expect(spy.written).toEqual(["1.eml", "3.eml"]);
  });

  test("a cancelled folder writes nothing", async () => {
    const spy = sink({ folder: null });
    const result = await runEmlExport(entries, async (id) => payload(id), spy);
    expect(result).toEqual({ saved: 0, failed: 0, cancelled: true });
    expect(spy.written).toEqual([]);
  });

  test("every message failing still reports how many", async () => {
    const spy = sink();
    const result = await runEmlExport(
      entries,
      async () => {
        throw new Error("offline");
      },
      spy,
    );
    expect(result).toEqual({ saved: 0, failed: 3, cancelled: false });
  });
});
