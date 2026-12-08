/**
 * Pure helpers for the `security` command lines that write keychain items.
 *
 * A secret must never reach a process's argv: while `security` starts, any
 * other process on the machine can read its command line with `ps`. Writes
 * therefore run `security -i`, which reads its command from stdin, and carry
 * the secret as hex (`-X`). Interactive mode accepts one line of about 4 KB
 * and treats anything longer as several bogus commands, so a secret that does
 * not fit is split into base64 chunks stored under `<account>#<n>` with a
 * short marker in the main item. Everything here is side-effect free so it can
 * be tested without touching a keychain.
 */
import { createHash } from "node:crypto";
import { AppError } from "../errors.ts";

/**
 * Prefix of a main item whose secret lives in chunk items. It is not valid
 * JSON, so it can never collide with an OAuth token document.
 */
export const CHUNK_MARKER = "bunmail-chunked:";

/**
 * Bytes of command text `security -i` accepts on one line. Its line buffer is
 * 4096 bytes; the margin keeps every line we build safely below that.
 */
export const LINE_BUDGET = 4000;

/** Upper bound on chunk items per secret. Only guards against a corrupt marker. */
export const MAX_CHUNKS = 4096;

export interface ChunkMarker {
  chunks: number;
  sha256: string;
}

export type MainItem =
  | { kind: "secret"; data: Buffer }
  | { kind: "chunks"; marker: ChunkMarker }
  | { kind: "corrupt" };

export interface WritePlan {
  /** Bytes to store under the account itself. */
  main: Buffer;
  /** Base64 text to store under `<account>#<index>`, in order. */
  chunks: Buffer[];
}

/** Quote one argument for the `security -i` line tokenizer. */
export function quoteArg(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function chunkAccount(account: string, index: number): string {
  return `${account}#${index}`;
}

export function sha256Hex(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** The one-line command `security -i` runs to create or update an item. */
export function addGenericPasswordLine(
  service: string,
  account: string,
  data: Buffer,
  keychain?: string,
): string {
  const target = keychain ? ` ${quoteArg(keychain)}` : "";
  return `add-generic-password -s ${quoteArg(service)} -a ${quoteArg(account)} -U -X ${quoteArg(data.toString("hex"))}${target}`;
}

/** Bytes the line costs before the hex digits of the secret. */
function lineOverhead(service: string, account: string, keychain?: string): number {
  return Buffer.byteLength(addGenericPasswordLine(service, account, Buffer.alloc(0), keychain));
}

/**
 * Split a secret into the items to write. A secret that fits on one line stays
 * a single item holding the exact bytes, which is the layout older builds
 * wrote, so existing entries keep working without migration.
 */
export function planWrite(
  service: string,
  account: string,
  data: Buffer,
  keychain?: string,
): WritePlan {
  if (lineOverhead(service, account, keychain) + data.length * 2 <= LINE_BUDGET) {
    return { main: data, chunks: [] };
  }

  // Chunk items carry base64 text, which never contains a newline: 4/3 of the
  // slice, doubled again because the line passes it as hex. One source byte
  // therefore costs 8/3 bytes of line. Size the chunks for the longest chunk
  // account so no line can exceed the budget.
  const overhead = lineOverhead(service, chunkAccount(account, MAX_CHUNKS - 1), keychain);
  const size = Math.floor((LINE_BUDGET - overhead) / 8) * 3;
  if (size < 3) throw new AppError("keychain.account_too_long", undefined, 500);

  const chunks: Buffer[] = [];
  for (let offset = 0; offset < data.length; offset += size) {
    chunks.push(Buffer.from(data.subarray(offset, offset + size).toString("base64"), "utf8"));
  }
  if (chunks.length > MAX_CHUNKS) {
    throw new AppError("keychain.credential_too_large", undefined, 500);
  }

  const marker: ChunkMarker = { chunks: chunks.length, sha256: sha256Hex(data) };
  return { main: Buffer.from(`${CHUNK_MARKER}${JSON.stringify(marker)}`, "utf8"), chunks };
}

/** Classify what was read from a main item. */
export function decodeMainItem(data: Buffer): MainItem {
  const text = data.toString("utf8");
  if (!text.startsWith(CHUNK_MARKER)) return { kind: "secret", data };
  try {
    const parsed = JSON.parse(text.slice(CHUNK_MARKER.length)) as Partial<ChunkMarker>;
    if (
      typeof parsed.chunks === "number" &&
      Number.isInteger(parsed.chunks) &&
      parsed.chunks >= 1 &&
      parsed.chunks <= MAX_CHUNKS &&
      typeof parsed.sha256 === "string" &&
      /^[0-9a-f]{64}$/.test(parsed.sha256)
    ) {
      return { kind: "chunks", marker: { chunks: parsed.chunks, sha256: parsed.sha256 } };
    }
  } catch {
    // A marker that does not parse means the entry is damaged.
  }
  return { kind: "corrupt" };
}

/** Join chunk items back into the secret, or null when they do not match the marker. */
export function reassemble(marker: ChunkMarker, parts: Array<Buffer | null>): Buffer | null {
  if (parts.length !== marker.chunks || parts.some((part) => part === null)) return null;
  const data = Buffer.from(parts.map((part) => part?.toString("utf8") ?? "").join(""), "base64");
  return sha256Hex(data) === marker.sha256 ? data : null;
}
