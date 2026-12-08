import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createKeychain,
  runSecurity,
  type OAuthTokenRecord,
  type SecurityRunner,
} from "../src/auth/keychain.ts";
import { AppError } from "../src/errors.ts";

// These tests drive the real `security` tool, but only ever against a
// throwaway keychain file, never the login keychain.
const available = process.platform === "darwin" && Bun.which("security") !== null;
const describeKeychain = available ? describe : describe.skip;

const SERVICE = "com.bunmail.desktop";
// Password of the throwaway keychain itself; it protects nothing.
const KEYCHAIN_PASSWORD = "bun-mail-test-keychain";

let dir = "";
let keychainPath = "";
let store: ReturnType<typeof createKeychain>;

const argvLog = () => join(dir, "logs", "argv.log");
const stdinLog = () => join(dir, "logs", "stdin.log");

async function security(...args: string[]): Promise<number> {
  const proc = Bun.spawn(["/usr/bin/security", ...args], { stdout: "pipe", stderr: "pipe" });
  await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).arrayBuffer(),
  ]);
  return proc.exited;
}

async function itemExists(account: string): Promise<boolean> {
  return (await security("find-generic-password", "-s", SERVICE, "-a", account, keychainPath)) === 0;
}

function tokens(accessBytes: number, refreshBytes: number): OAuthTokenRecord {
  const filler = (size: number, seed: string) =>
    seed.repeat(Math.ceil(size / seed.length)).slice(0, size);
  return {
    accessToken: `eyJ0.${filler(accessBytes, "aB3xQ9kL7mN2pR5sT8vW1yZ4cD6fG0hJ")}.sig`,
    refreshToken: filler(refreshBytes, "1rE4fR6eS8hT0oK2eN4aM6uS8tR0iN2g"),
    expiresAt: 1_795_000_000_000,
    scope: "openid profile email offline_access https://outlook.office.com/IMAP.AccessAsUser.All",
    tokenType: "Bearer",
  };
}

/**
 * Runs the real `security` and records every call, but refuses anything that
 * could touch the login keychain: writes arrive as `security -i` on stdin and
 * must name the test keychain on that line, every other command must name it
 * in argv. An over-long interactive line is what this catches, because
 * `security` would otherwise run the truncated command against the default
 * keychain.
 */
function guard(): SecurityRunner {
  return async (args, input) => {
    appendFileSync(argvLog(), `${args.join("\n")}\n`);
    if (input !== undefined) appendFileSync(stdinLog(), input);
    const targetsTestKeychain =
      input === undefined
        ? args.includes(keychainPath)
        : input.trimEnd().endsWith(`"${keychainPath}"`);
    if (!targetsTestKeychain) {
      return {
        code: 99,
        stdout: Buffer.alloc(0),
        stderr: Buffer.from("guard: command does not target the test keychain"),
      };
    }
    return runSecurity(args, input);
  };
}

describeKeychain("keychain", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "bun-mail-keychain-"));
    mkdirSync(join(dir, "logs"), { recursive: true });
    keychainPath = join(dir, "test.keychain");
    expect(await security("create-keychain", "-p", KEYCHAIN_PASSWORD, keychainPath)).toBe(0);
    expect(await security("unlock-keychain", "-p", KEYCHAIN_PASSWORD, keychainPath)).toBe(0);
    store = createKeychain(SERVICE, { keychain: keychainPath, run: guard() });
  });

  afterAll(async () => {
    if (keychainPath) await security("delete-keychain", keychainPath);
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  test("stores and reads printable passwords back byte for byte", async () => {
    const passwords = [
      "app-password-1234",
      'spaces and "quotes" \\ backslash',
      "x".repeat(300),
      "trailing space ",
    ];
    for (const [index, password] of passwords.entries()) {
      const account = `roundtrip-${index}@example.com`;
      await store.savePassword(account, password);
      expect(await store.getPassword(account)).toBe(password);
    }
  });

  test("keeps non-ASCII secrets, which security -w prints as hex", async () => {
    // Long-standing behaviour of `security find-generic-password -w`: data
    // outside printable ASCII comes back as hex. The write is still verified
    // against that form, so such a secret is stored intact.
    const passwords = ["üñïçø∂é-密码", "ends-with-newline\n"];
    for (const [index, password] of passwords.entries()) {
      const account = `hexform-${index}@example.com`;
      await store.savePassword(account, password);
      expect(await store.getPassword(account)).toBe(Buffer.from(password, "utf8").toString("hex"));
    }
  });

  test("updates an existing password in place", async () => {
    await store.savePassword("update@example.com", "first");
    await store.savePassword("update@example.com", "second");
    expect(await store.getPassword("update@example.com")).toBe("second");
  });

  test("reports a missing password", async () => {
    await expect(store.getPassword("nobody@example.com")).rejects.toThrow(
      "keychain.password_missing",
    );
  });

  test("deletes a password", async () => {
    await store.savePassword("delete@example.com", "gone-soon");
    await store.deletePassword("delete@example.com");
    await expect(store.getPassword("delete@example.com")).rejects.toThrow(
      "keychain.password_missing",
    );
    expect(await itemExists("delete@example.com")).toBe(false);
  });

  test("keeps token documents that fit in one item", async () => {
    const record = tokens(400, 300);
    await store.saveOAuthTokens("small@example.com", record);
    expect(await store.getOAuthTokens("small@example.com")).toEqual(record);
    expect(await itemExists("oauth:small@example.com")).toBe(true);
    expect(await itemExists("oauth:small@example.com#0")).toBe(false);
  });

  test("splits a large token document into chunk items", async () => {
    const record = tokens(1800, 1300);
    await store.saveOAuthTokens("large@example.com", record);
    expect(await store.getOAuthTokens("large@example.com")).toEqual(record);
    expect(await itemExists("oauth:large@example.com#0")).toBe(true);
    expect(await itemExists("oauth:large@example.com#1")).toBe(true);
  });

  test("shrinking back to one item removes the leftover chunks", async () => {
    await store.saveOAuthTokens("shrink@example.com", tokens(1800, 1300));
    const small = tokens(300, 200);
    await store.saveOAuthTokens("shrink@example.com", small);
    expect(await store.getOAuthTokens("shrink@example.com")).toEqual(small);
    expect(await itemExists("oauth:shrink@example.com#0")).toBe(false);
  });

  test("growing from one item to chunks replaces the entry", async () => {
    await store.saveOAuthTokens("grow@example.com", tokens(300, 200));
    const large = tokens(1800, 1300);
    await store.saveOAuthTokens("grow@example.com", large);
    expect(await store.getOAuthTokens("grow@example.com")).toEqual(large);
  });

  test("deleting tokens removes the chunk items too", async () => {
    await store.saveOAuthTokens("purge@example.com", tokens(1800, 1300));
    await store.deleteOAuthTokens("purge@example.com");
    expect(await store.getOAuthTokens("purge@example.com")).toBeNull();
    expect(await itemExists("oauth:purge@example.com")).toBe(false);
    expect(await itemExists("oauth:purge@example.com#0")).toBe(false);
    expect(await itemExists("oauth:purge@example.com#1")).toBe(false);
  });

  test("reads an entry written by an older build", async () => {
    // The pre-chunking layout: one item, secret passed with -w.
    expect(
      await security(
        "add-generic-password",
        "-s",
        SERVICE,
        "-a",
        "legacy@example.com",
        "-w",
        "legacy-secret",
        "-U",
        keychainPath,
      ),
    ).toBe(0);
    expect(await store.getPassword("legacy@example.com")).toBe("legacy-secret");
  });

  test("reports a failed write without echoing the secret", async () => {
    // Fails the way an over-long line does: `security` quotes the command,
    // hex and all, on stderr.
    const failing = createKeychain(SERVICE, {
      keychain: keychainPath,
      run: async (_args, input) => ({
        code: 1,
        stdout: Buffer.alloc(0),
        stderr: Buffer.from(`security: unknown command "${input ?? ""}"\n`),
      }),
    });
    const error = await failing
      .savePassword("x@example.com", "secret")
      .then(() => null)
      .catch((cause: Error) => cause);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("keychain.password_write_failed");
    const detail = String((error as AppError).params?.detail ?? "");
    expect(detail).toContain("[redacted]");
    expect(detail).not.toContain(Buffer.from("secret", "utf8").toString("hex"));
  });

  test("never puts a secret in a process's argv", async () => {
    writeFileSync(argvLog(), "");
    writeFileSync(stdinLog(), "");

    const password = "argv-leak-canary-9f3a";
    await store.savePassword("canary@example.com", password);
    const large = tokens(1800, 1300);
    await store.saveOAuthTokens("canary@example.com", large);

    const argv = await Bun.file(argvLog()).text();
    const stdin = await Bun.file(stdinLog()).text();
    // Writes run `security -i`; the secret only ever appears on stdin, as hex.
    expect(argv.split("\n")[0]).toBe("-i");
    expect(argv).not.toContain(password);
    expect(argv).not.toContain(Buffer.from(password, "utf8").toString("hex"));
    expect(argv).not.toContain(large.accessToken.slice(0, 40));
    expect(argv).not.toContain(Buffer.from(large.accessToken, "utf8").toString("hex").slice(0, 40));
    expect(stdin).toContain(Buffer.from(password, "utf8").toString("hex"));

    expect(await store.getPassword("canary@example.com")).toBe(password);
    expect(await store.getOAuthTokens("canary@example.com")).toEqual(large);
  });
});
