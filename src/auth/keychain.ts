import { KEYCHAIN_SERVICE } from "../config.ts";
import { AppError } from "../errors.ts";
import {
  MAX_CHUNKS,
  addGenericPasswordLine,
  chunkAccount,
  decodeMainItem,
  planWrite,
  reassemble,
} from "./keychain-codec.ts";

// Credentials never touch SQLite. They live in the macOS login keychain under
// a service name owned by this app, keyed by the account email.
//
// Writes run `security -i` and feed the command, secret included, through
// stdin. A secret passed as `-w <password>` sits in the `security` process's
// argv instead, where `ps` can read it for as long as the command runs.
// keychain-codec.ts explains the chunking used for secrets too large for one
// interactive line.

const SECURITY = "/usr/bin/security";

export interface CommandResult {
  code: number;
  stdout: Buffer;
  stderr: Buffer;
}

export type SecurityRunner = (args: string[], input?: string) => Promise<CommandResult>;

/** Runs `security`; `input` is written to the child's stdin. */
export async function runSecurity(args: string[], input?: string): Promise<CommandResult> {
  const proc = Bun.spawn([SECURITY, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    stdin: input === undefined ? "ignore" : "pipe",
  });
  // Drain the pipes before writing stdin so neither side can block the other.
  const stdout = new Response(proc.stdout).arrayBuffer();
  const stderr = new Response(proc.stderr).arrayBuffer();
  if (input !== undefined && proc.stdin) {
    try {
      const written = proc.stdin.write(input);
      if (written instanceof Promise) await written;
      const ended = proc.stdin.end();
      if (ended instanceof Promise) await ended;
    } catch {
      // The child is already gone; its exit code reports the failure.
    }
  }
  const [out, err, code] = await Promise.all([stdout, stderr, proc.exited]);
  return { code, stdout: Buffer.from(out), stderr: Buffer.from(err) };
}

function describeFailure(code: number, stderr: Buffer): string {
  // An over-long line makes `security` echo the leftover text as "unknown
  // command", which would repeat the secret's hex. Long hex runs carry no
  // diagnostic value, so drop them.
  const detail = stderr
    .toString("utf8")
    .replace(/[0-9a-fA-F]{8,}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  return detail ? `security exit code ${code}: ${detail.slice(0, 200)}` : `security exit code ${code}`;
}

/** What a keychain item holds; picks the wording of a write failure. */
type KeychainItem = "password" | "tokens";

/**
 * `security -w` prints printable data as is and anything else as hex, so a
 * secret outside ASCII reads back in its hex form. Either way the stored bytes
 * are the ones that were written.
 */
function storedMatches(stored: Buffer, data: Buffer): boolean {
  return stored.equals(data) || stored.toString("utf8").toLowerCase() === data.toString("hex");
}

// OAuth providers never store a password. Access/refresh tokens live under a
// separate keychain account so both credential kinds can coexist while an
// account switches authentication methods.
const OAUTH_ACCOUNT_PREFIX = "oauth:";

export interface OAuthTokenRecord {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  scope?: string;
  tokenType?: string;
}

export interface Keychain {
  savePassword(account: string, password: string): Promise<void>;
  getPassword(account: string): Promise<string>;
  deletePassword(account: string): Promise<void>;
  saveOAuthTokens(email: string, tokens: OAuthTokenRecord): Promise<void>;
  getOAuthTokens(email: string): Promise<OAuthTokenRecord | null>;
  deleteOAuthTokens(email: string): Promise<void>;
}

export interface KeychainOptions {
  /** Keychain file to use instead of the default (login) keychain. */
  keychain?: string;
  /** Command runner; tests wrap it to observe and constrain what is executed. */
  run?: SecurityRunner;
}

/**
 * Keychain access for one service name. The app uses the default keychain and
 * the real `security` tool; tests point both at a throwaway keychain.
 */
export function createKeychain(service: string, options: KeychainOptions = {}): Keychain {
  const { keychain, run = runSecurity } = options;
  const target = keychain ? [keychain] : [];

  async function add(account: string, data: Buffer, item: KeychainItem): Promise<void> {
    const line = `${addGenericPasswordLine(service, account, data, keychain)}\n`;
    const result = await run(["-i"], line);
    if (result.code !== 0) {
      throw new AppError(
        item === "password" ? "keychain.password_write_failed" : "keychain.tokens_write_failed",
        { detail: describeFailure(result.code, result.stderr) },
        500,
      );
    }
  }

  /** The stored bytes, or null when the item does not exist or cannot be read. */
  async function find(account: string): Promise<Buffer | null> {
    const result = await run([
      "find-generic-password",
      "-s",
      service,
      "-a",
      account,
      "-w",
      ...target,
    ]);
    if (result.code !== 0) return null;
    // `-w` prints the password followed by one newline.
    const bytes = result.stdout;
    return bytes.length > 0 && bytes[bytes.length - 1] === 0x0a ? bytes.subarray(0, -1) : bytes;
  }

  async function read(account: string): Promise<Buffer | null> {
    const main = await find(account);
    if (!main) return null;
    const item = decodeMainItem(main);
    if (item.kind === "secret") return item.data;
    if (item.kind === "corrupt") return null;
    const parts: Array<Buffer | null> = [];
    for (let index = 0; index < item.marker.chunks; index++) {
      parts.push(await find(chunkAccount(account, index)));
    }
    return reassemble(item.marker, parts);
  }

  /** Delete `<account>#<n>` items from `from` up to the first missing one. */
  async function prune(account: string, from: number): Promise<void> {
    for (let index = from; index < from + MAX_CHUNKS; index++) {
      const result = await run([
        "delete-generic-password",
        "-s",
        service,
        "-a",
        chunkAccount(account, index),
        ...target,
      ]);
      if (result.code !== 0) return;
    }
  }

  async function write(account: string, data: Buffer, item: KeychainItem): Promise<void> {
    const plan = planWrite(service, account, data, keychain);
    // Chunks first, marker last, so an interrupted first write leaves no
    // entry rather than a half-written one. An interrupted update of an
    // existing chunked entry can leave it unreadable; the checksum in the
    // marker makes that show up as a missing credential, not a wrong one.
    for (const [index, chunk] of plan.chunks.entries()) {
      await add(chunkAccount(account, index), chunk, item);
    }
    await add(account, plan.main, item);
    await prune(account, plan.chunks.length);

    const stored = await read(account);
    if (!stored || !storedMatches(stored, data)) {
      throw new AppError(
        item === "password" ? "keychain.password_verify_failed" : "keychain.tokens_verify_failed",
        undefined,
        500,
      );
    }
  }

  async function remove(account: string): Promise<void> {
    await run(["delete-generic-password", "-s", service, "-a", account, ...target]);
    await prune(account, 0);
  }

  function oauthAccount(email: string): string {
    return `${OAUTH_ACCOUNT_PREFIX}${email}`;
  }

  return {
    async savePassword(account, password) {
      await write(account, Buffer.from(password, "utf8"), "password");
    },

    async getPassword(account) {
      const data = await read(account);
      if (!data) throw new AppError("keychain.password_missing", { email: account }, 400);
      return data.toString("utf8");
    },

    async deletePassword(account) {
      await remove(account);
    },

    async saveOAuthTokens(email, tokens) {
      await write(oauthAccount(email), Buffer.from(JSON.stringify(tokens), "utf8"), "tokens");
    },

    async getOAuthTokens(email) {
      const data = await read(oauthAccount(email));
      if (!data) return null;
      try {
        const parsed = JSON.parse(data.toString("utf8")) as Partial<OAuthTokenRecord>;
        if (
          typeof parsed.accessToken !== "string" ||
          typeof parsed.refreshToken !== "string" ||
          typeof parsed.expiresAt !== "number"
        ) {
          return null;
        }
        return {
          accessToken: parsed.accessToken,
          refreshToken: parsed.refreshToken,
          expiresAt: parsed.expiresAt,
          scope: typeof parsed.scope === "string" ? parsed.scope : undefined,
          tokenType: typeof parsed.tokenType === "string" ? parsed.tokenType : undefined,
        };
      } catch {
        return null;
      }
    },

    async deleteOAuthTokens(email) {
      await remove(oauthAccount(email));
    },
  };
}

const loginKeychain = createKeychain(KEYCHAIN_SERVICE);

export const savePassword = loginKeychain.savePassword;
export const getPassword = loginKeychain.getPassword;
export const deletePassword = loginKeychain.deletePassword;
export const saveOAuthTokens = loginKeychain.saveOAuthTokens;
export const getOAuthTokens = loginKeychain.getOAuthTokens;
export const deleteOAuthTokens = loginKeychain.deleteOAuthTokens;
