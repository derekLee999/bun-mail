import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb } from "../src/db/index.ts";
import { deleteAccountRow, insertAccount } from "../src/db/repo.ts";
import {
  MAX_SIGNATURE_NAME_LENGTH,
  SignatureError,
  createSignature,
  deleteSignature,
  getSignature,
  getSignatureBelowQuote,
  listSignatureDefaults,
  listSignatures,
  setSignatureBelowQuote,
  setSignatureDefault,
  signatureState,
  updateSignature,
} from "../src/signatures.ts";
import { htmlToText, textToHtml } from "../web/src/lib/compose.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-signatures-"));
const accountId = crypto.randomUUID();

function seedAccount(id: string, email: string) {
  insertAccount({
    id,
    email,
    display_name: "Test",
    provider: "gmail",
    color: "#2f5fd0",
    sort_order: 0,
    created_at: new Date().toISOString(),
  });
}

beforeAll(() => {
  initDb(join(dir, "mail.db"));
  seedAccount(accountId, "me@example.com");
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("signature list", () => {
  test("creates, renames, edits and deletes", () => {
    const created = createSignature({ name: "  工作  ", html: "<p>此致</p>" });
    expect(created.name).toBe("工作");
    expect(created.html).toBe("<p>此致</p>");
    expect(listSignatures().map((signature) => signature.id)).toContain(created.id);

    const renamed = updateSignature(created.id, { name: "个人" });
    expect(renamed.name).toBe("个人");
    // An omitted field keeps its value.
    expect(updateSignature(created.id, { html: "<p>敬礼</p>" }).name).toBe("个人");
    expect(getSignature(created.id)?.html).toBe("<p>敬礼</p>");

    deleteSignature(created.id);
    expect(getSignature(created.id)).toBeNull();
    expect(() => deleteSignature(created.id)).toThrow(SignatureError);
  });

  test("rejects an empty or overlong name", () => {
    expect(() => createSignature({ name: "   ", html: "" })).toThrow(SignatureError);
    expect(() =>
      createSignature({ name: "x".repeat(MAX_SIGNATURE_NAME_LENGTH + 1), html: "" }),
    ).toThrow(SignatureError);
    expect(() => updateSignature("missing", { name: "x" })).toThrow(SignatureError);
  });

  test("keeps creation order", () => {
    const first = createSignature({ name: "A", html: "" });
    const second = createSignature({ name: "B", html: "" });
    const third = createSignature({ name: "C", html: "" });
    expect(listSignatures().map((signature) => signature.name)).toEqual([
      "A",
      "B",
      "C",
    ]);
    for (const signature of [first, second, third]) deleteSignature(signature.id);
  });
});

describe("per-account defaults", () => {
  test("stores a choice for new mail and for replies", () => {
    const signature = createSignature({ name: "默认", html: "<p>签名</p>" });
    setSignatureDefault(accountId, "new", signature.id);
    setSignatureDefault(accountId, "reply", null);

    expect(listSignatureDefaults()[accountId]).toEqual({
      new: signature.id,
      reply: null,
    });

    // Setting one kind leaves the other alone.
    setSignatureDefault(accountId, "reply", signature.id);
    expect(signatureState().defaults[accountId]).toEqual({
      new: signature.id,
      reply: signature.id,
    });

    setSignatureDefault(accountId, "new", null);
    expect(signatureState().defaults[accountId]).toEqual({
      new: null,
      reply: signature.id,
    });
  });

  test("rejects unknown accounts and signatures", () => {
    expect(() => setSignatureDefault("nope", "new", null)).toThrow(SignatureError);
    expect(() => setSignatureDefault(accountId, "new", "nope")).toThrow(SignatureError);
  });

  test("clears the choice when the signature is deleted", () => {
    const signature = createSignature({ name: "临时", html: "" });
    setSignatureDefault(accountId, "new", signature.id);
    setSignatureDefault(accountId, "reply", signature.id);
    deleteSignature(signature.id);
    expect(signatureState().defaults[accountId]).toEqual({ new: null, reply: null });
  });

  test("drops the choice when the account is deleted", () => {
    const other = crypto.randomUUID();
    seedAccount(other, "other@example.com");
    const signature = createSignature({ name: "另一个", html: "" });
    setSignatureDefault(other, "new", signature.id);
    deleteAccountRow(other);
    expect(signatureState().defaults[other]).toBeUndefined();
    deleteSignature(signature.id);
  });
});

describe("placement", () => {
  test("remembers whether the signature goes below the quote", () => {
    expect(getSignatureBelowQuote()).toBe(false);
    setSignatureBelowQuote(true);
    expect(signatureState().belowQuote).toBe(true);
    setSignatureBelowQuote(false);
    expect(signatureState().belowQuote).toBe(false);
  });
});

describe("signature editor text", () => {
  test("round-trips plain text through HTML", () => {
    for (const text of ["此致\n敬礼", "第一段\n\n第二段", "a < b & c > d", ""]) {
      expect(htmlToText(textToHtml(text))).toBe(text);
    }
  });

  test("turns line breaks and entities back into text", () => {
    expect(htmlToText("<p>第一行<br>第二行</p>")).toBe("第一行\n第二行");
    expect(htmlToText("<p>&lt;tag&gt; &amp; &quot;q&quot;</p>")).toBe('<tag> & "q"');
  });
});
