import { describe, expect, test } from "bun:test";
import { decodeMicrosoftIdentity, isValidClientId } from "../src/auth/microsoft.ts";

function idToken(claims: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value), "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(claims)}.signature`;
}

describe("Microsoft identity", () => {
  test("reads the mailbox address and display name from the id token", () => {
    const identity = decodeMicrosoftIdentity(
      idToken({ preferred_username: "Alice@Outlook.com", name: "Alice" }),
    );
    expect(identity).toEqual({ email: "alice@outlook.com", name: "Alice" });
  });

  test("falls back through email and upn claims", () => {
    expect(decodeMicrosoftIdentity(idToken({ email: "bob@contoso.com" }))?.email).toBe(
      "bob@contoso.com",
    );
    expect(decodeMicrosoftIdentity(idToken({ upn: "carol@contoso.com" }))?.email).toBe(
      "carol@contoso.com",
    );
  });

  test("rejects tokens without an address", () => {
    expect(decodeMicrosoftIdentity(undefined)).toBeNull();
    expect(decodeMicrosoftIdentity("not-a-jwt")).toBeNull();
    expect(decodeMicrosoftIdentity(idToken({ name: "No Address" }))).toBeNull();
  });

  test("validates application client ids", () => {
    expect(isValidClientId("00000000-0000-0000-0000-000000000000")).toBe(true);
    expect(isValidClientId("not-a-guid")).toBe(false);
    expect(isValidClientId("")).toBe(false);
  });
});