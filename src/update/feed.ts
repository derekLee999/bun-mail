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
 *   "version": "0.1.1",
 *   "build": 12,
 *   "publishedAt": "2026-12-02T21:30:00Z",
 *   "notes": "…",
 *   "pageUrl": "https://github.com/owner/repo/releases/tag/v0.1.1",
 *   "download": {
 *     "url": "https://github.com/owner/repo/releases/download/v0.1.1/Bun-Mail-0.1.1.dmg",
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

import { log } from "../util.ts";

export class UpdateFeedError extends Error {}

const VERSION_PATTERN = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+][0-9A-Za-z.-]+)?$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

/** Parses "0.1.2" / "v0.1" into numeric components; throws on junk. */
export function parseVersion(version: string): [number, number, number] {
  const match = VERSION_PATTERN.exec(version.trim());
  if (!match) throw new UpdateFeedError(`版本号格式不正确：${version}`);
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
  if (!record) throw new UpdateFeedError("更新信息格式不正确");

  const version = readString(record.version);
  if (!version) throw new UpdateFeedError("更新信息缺少版本号");
  parseVersion(version);

  const download = asRecord(record.download) ?? record;
  const url = readString(download.url) ?? readString(record.downloadUrl);
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new UpdateFeedError("更新信息里的下载地址无效");
  }

  const assets = asRecord(record.download);
  const statedSize = readPositiveNumber(assets?.size);
  const sha256Raw = readString(assets?.sha256);
  if (sha256Raw && !SHA256_PATTERN.test(sha256Raw)) {
    throw new UpdateFeedError("更新信息里的 SHA-256 无效");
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
    throw new UpdateFeedError("无法连接更新服务器，请检查网络后重试");
  }

  if (response.status === 404) {
    throw new UpdateFeedError("还没有发布过可更新的版本");
  }
  if (!response.ok) {
    throw new UpdateFeedError(`检查更新失败（HTTP ${response.status}）`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new UpdateFeedError("更新信息不是有效的 JSON");
  }
  return parseFeed(payload);
}
