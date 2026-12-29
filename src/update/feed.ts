/**
 * Update feed: a small JSON document published as a GitHub Release asset
 * (`latest.json`). The app reads it through the stable URL
 * `https://github.com/<owner>/<repo>/releases/latest/download/latest.json`,
 * which redirects to the newest published release. Using the release asset
 * instead of the GitHub REST API keeps update checks free of API rate limits
 * and needs no credentials.
 *
 * Schema:
 * {
 *   "version": "26.12.0",
 *   "build": 12,
 *   "publishedAt": "2026-12-02T21:30:00Z",
 *   "notes": "…",
 *   "pageUrl": "https://github.com/owner/repo/releases/tag/v26.12.0",
 *   "download": {
 *     "url": "https://github.com/owner/repo/releases/download/v26.12.0/Bun-Mail-26.12.0.dmg",
 *     "size": 45095727,
 *     "sha256": "…"
 *   }
 * }
 */

export interface UpdateFeedDownload {
  url: string;
  size: number | null;
  sha256: string | null;
}

export interface UpdateFeed {
  version: string;
  build: number | null;
  publishedAt: string | null;
  notes: string | null;
  pageUrl: string | null;
  download: UpdateFeedDownload;
}

import type { ErrorParams } from "../../shared/errors.ts";
import { AppError } from "../errors.ts";
import { log } from "../util.ts";

/**
 * The feed or a version string is unusable. It only ever reaches the UI as
 * `UpdateSnapshot.error`, so the HTTP status it carries is not used.
 */
export class UpdateFeedError extends AppError {
  constructor(code: string, params?: ErrorParams) {
    super(code, params);
    this.name = "UpdateFeedError";
  }
}

const VERSION_PATTERN = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+][0-9A-Za-z.-]+)?$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

/**
 * Parses a release version ("26.12.0", and legacy "0.1.2" / "v1.2") into
 * numeric components; throws on junk. CalVer is compared numerically, never
 * as a string, so 27.10.0 > 27.9.0 and 26.12.10 > 26.12.9.
 */
export function parseVersion(version: string): [number, number, number] {
  const match = VERSION_PATTERN.exec(version.trim());
  if (!match) throw new UpdateFeedError("update.version_invalid", { version });
  return [
    Number.parseInt(match[1] ?? "0", 10),
    Number.parseInt(match[2] ?? "0", 10),
    Number.parseInt(match[3] ?? "0", 10),
  ];
}

/** Negative when `a` is older than `b`, 0 when equal, positive when newer. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let index = 0; index < 3; index += 1) {
    const delta = left[index] - right[index];
    if (delta !== 0) return delta < 0 ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function readPositiveNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return Math.round(value);
}

/** Validates the feed payload; returns a normalized object or throws. */
export function parseFeed(payload: unknown): UpdateFeed {
  const record = asRecord(payload);
  if (!record) throw new UpdateFeedError("update.feed_invalid");

  const version = readString(record.version);
  if (!version) throw new UpdateFeedError("update.feed_version_missing");
  parseVersion(version);

  const download = asRecord(record.download) ?? record;
  const url = readString(download.url) ?? readString(record.downloadUrl);
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new UpdateFeedError("update.feed_url_invalid");
  }

  const assets = asRecord(record.download);
  const statedSize = readPositiveNumber(assets?.size);
  const sha256Raw = readString(assets?.sha256);
  if (sha256Raw && !SHA256_PATTERN.test(sha256Raw)) {
    throw new UpdateFeedError("update.feed_checksum_invalid");
  }

  return {
    version: version.replace(/^v/i, ""),
    build: readPositiveNumber(record.build),
    publishedAt: readString(record.publishedAt),
    notes: readString(record.notes),
    pageUrl: readString(record.pageUrl) ?? readString(record.htmlUrl),
    download: {
      url,
      size: statedSize,
      sha256: sha256Raw ? sha256Raw.toLowerCase() : null,
    },
  };
}

export interface FeedFetchOptions {
  userAgent?: string;
  fetcher?: typeof fetch;
}

/** Downloads and validates `latest.json`. */
export async function loadUpdateFeed(
  url: string,
  options: FeedFetchOptions = {},
): Promise<UpdateFeed> {
  const fetcher = options.fetcher ?? fetch;
  let response: Response;
  try {
    response = await fetcher(url, {
      headers: {
        accept: "application/json",
        "cache-control": "no-cache",
        "user-agent": options.userAgent ?? "BunMail",
      },
      redirect: "follow",
      cache: "no-store",
    });
  } catch (error) {
    // Technical detail (ECONNREFUSED, DNS, TLS) belongs in the server log; the
    // title bar shows something the user can act on.
    const reason = error instanceof Error ? error.message : String(error);
    log("update", `连接更新服务器失败：${reason}`);
    throw new UpdateFeedError("update.server_unreachable");
  }

  if (response.status === 404) {
    throw new UpdateFeedError("update.no_release");
  }
  if (!response.ok) {
    throw new UpdateFeedError("update.check_http_error", { status: response.status });
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new UpdateFeedError("update.feed_not_json");
  }
  return parseFeed(payload);
}
