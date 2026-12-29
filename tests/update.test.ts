import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareVersions,
  isNewerVersion,
  loadUpdateFeed,
  parseFeed,
  parseVersion,
} from "../src/update/feed.ts";
import { UpdateManager, type UpdateManagerOptions } from "../src/update/manager.ts";

const validFeed = {
  version: "0.1.2",
  build: 12,
  notes: "修复若干问题",
  pageUrl: "https://github.com/derekLee999/bun-mail/releases/tag/v0.1.2",
  download: {
    url: "https://github.com/derekLee999/bun-mail/releases/download/v0.1.2/Bun-Mail-0.1.2.dmg",
    size: 1234,
    sha256: "a".repeat(64),
  },
};

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bunmail-update-test-"));
  tempDirs.push(dir);
  return dir;
}

function makeAppBundle(dir: string): string {
  const app = join(dir, "Bun Mail.app");
  mkdirSync(join(app, "Contents"), { recursive: true });
  return app;
}

function makeManager(
  overrides: Partial<UpdateManagerOptions> = {},
): { manager: UpdateManager; appPath: string; tempDir: string } {
  const tempDir = makeTempDir();
  const appPath = makeAppBundle(join(tempDir, "Applications"));
  const manager = new UpdateManager({
    currentVersion: "0.1.1",
    appBundlePath: appPath,
    feedUrl: "https://example.invalid/latest.json",
    downloadDir: join(tempDir, "updates"),
    autoCheck: false,
    verifyDownloads: false,
    feedLoader: async () => parseFeed(validFeed),
    downloader: async (_download, destination, onProgress) => {
      onProgress?.({ received: 600, total: 1234 });
      await Bun.write(destination, "dmg-bytes");
      return { sha256: "a".repeat(64), bytes: 1234 };
    },
    installer: async () => {},
    ...overrides,
  });
  return { manager, appPath, tempDir };
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("update version handling", () => {
  test("parses dotted and v-prefixed versions", () => {
    expect(parseVersion("0.1.2")).toEqual([0, 1, 2]);
    expect(parseVersion("v1.2")).toEqual([1, 2, 0]);
    expect(parseVersion("2")).toEqual([2, 0, 0]);
    expect(parseVersion("1.2.3-beta.1")).toEqual([1, 2, 3]);
    expect(() => parseVersion("latest")).toThrow();
  });

  test("compares versions numerically", () => {
    expect(compareVersions("0.1.0", "0.1.1")).toBe(-1);
    expect(compareVersions("0.2.0", "0.1.9")).toBe(1);
    expect(compareVersions("v1.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.10.0", "1.9.9")).toBe(1);
  });

  test("detects a newer release", () => {
    expect(isNewerVersion("0.1.2", "0.1.1")).toBe(true);
    expect(isNewerVersion("0.1.1", "0.1.1")).toBe(false);
    expect(isNewerVersion("0.1.0", "0.1.1")).toBe(false);
  });

  test("orders CalVer releases numerically across months, years and patches", () => {
    expect(parseVersion("26.12.0")).toEqual([26, 12, 0]);
    expect(parseVersion("v27.1.10")).toEqual([27, 1, 10]);
    expect(compareVersions("27.10.0", "27.9.0")).toBe(1);
    expect(compareVersions("26.12.10", "26.12.9")).toBe(1);
    expect(compareVersions("27.1.0", "26.12.99")).toBe(1);
    expect(isNewerVersion("26.12.0", "26.12.0")).toBe(false);
    expect(isNewerVersion("26.12.1", "26.12.0")).toBe(true);
    expect(isNewerVersion("27.1.0", "26.12.99")).toBe(true);
    // Users on the last SemVer release must be offered the first CalVer one.
    expect(isNewerVersion("26.12.0", "0.3.0")).toBe(true);
  });
});

describe("update feed parsing", () => {
  test("normalizes a valid feed", () => {
    const feed = parseFeed({ ...validFeed, version: "v0.1.2" });
    expect(feed.version).toBe("0.1.2");
    expect(feed.download.url).toBe(validFeed.download.url);
    expect(feed.download.sha256).toBe("a".repeat(64));
    expect(feed.notes).toBe("修复若干问题");
  });

  test("accepts a flat downloadUrl fallback", () => {
    const feed = parseFeed({ version: "0.1.2", downloadUrl: validFeed.download.url });
    expect(feed.download.url).toBe(validFeed.download.url);
    expect(feed.download.size).toBeNull();
  });

  test("rejects malformed feeds", () => {
    expect(() => parseFeed(null)).toThrow();
    expect(() => parseFeed({ download: validFeed.download })).toThrow();
    expect(() => parseFeed({ version: "0.1.2" })).toThrow();
    expect(() => parseFeed({ version: "0.1.2", download: { url: "file:///tmp/x.dmg" } })).toThrow();
    expect(() =>
      parseFeed({ version: "0.1.2", download: { url: validFeed.download.url, sha256: "nope" } }),
    ).toThrow();
  });

  test("loads a feed through fetch and reports HTTP failures", async () => {
    const okFetcher = (async () =>
      new Response(JSON.stringify(validFeed), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    const feed = await loadUpdateFeed("https://example.invalid/latest.json", { fetcher: okFetcher });
    expect(feed.version).toBe("0.1.2");

    const missingFetcher = (async () => new Response("not found", { status: 404 })) as unknown as typeof fetch;
    await expect(
      loadUpdateFeed("https://example.invalid/latest.json", { fetcher: missingFetcher }),
    ).rejects.toThrow("update.no_release");

    const brokenFetcher = (async () =>
      new Response("<html>oops</html>", { status: 200 })) as unknown as typeof fetch;
    await expect(
      loadUpdateFeed("https://example.invalid/latest.json", { fetcher: brokenFetcher }),
    ).rejects.toThrow("update.feed_not_json");
  });
});

describe("update manager", () => {
  test("reports an available update", async () => {
    const { manager } = makeManager();
    const snapshot = await manager.check("manual");
    expect(snapshot.phase).toBe("available");
    expect(snapshot.latestVersion).toBe("0.1.2");
    expect(snapshot.currentVersion).toBe("0.1.1");
    expect(snapshot.error).toBeNull();
    expect(snapshot.canInstall).toBe(true);
  });

  test("reports up-to-date when the feed is not newer", async () => {
    const { manager } = makeManager({
      currentVersion: "0.1.2",
    });
    const snapshot = await manager.check();
    expect(snapshot.phase).toBe("up-to-date");
    expect(snapshot.latestVersion).toBe("0.1.2");
  });

  test("turns failures into a dismissible error", async () => {
    const { manager } = makeManager({
      feedLoader: async () => {
        throw new Error("无法连接更新服务器：offline");
      },
    });
    const failed = await manager.check();
    expect(failed.phase).toBe("error");
    // A failure that is not ours keeps its raw text as the notice's message.
    expect(failed.error?.code).toBe("internal");
    expect(failed.error?.message).toContain("offline");

    const dismissed = manager.dismiss();
    expect(dismissed.phase).toBe("idle");
    expect(dismissed.error).toBeNull();
  });

  test("refuses to install when no app bundle is available", async () => {
    const { manager } = makeManager({ appBundlePath: null });
    await manager.check();
    const snapshot = await manager.downloadAndInstall();
    expect(snapshot.phase).toBe("error");
    expect(snapshot.error?.code).toBe("update.install_unsupported");
  });

  test("downloads, verifies and installs an update", async () => {
    const calls: string[] = [];
    const { manager, appPath } = makeManager({
      installer: async (dmg, target, options) => {
        calls.push(`install:${target}:${options?.expectedVersion ?? ""}`);
      },
      notarizationVerifier: async () => {
        calls.push("verify");
      },
      verifyDownloads: true,
    });
    await manager.check();
    const snapshot = await manager.downloadAndInstall();

    expect(snapshot.phase).toBe("installed");
    expect(snapshot.installedVersion).toBe("0.1.2");
    expect(snapshot.progress).toBeNull();
    expect(calls).toEqual(["verify", `install:${appPath}:0.1.2`]);
  });

  test("rejects a download whose hash does not match the feed", async () => {
    const { manager } = makeManager({
      downloader: async (_download, destination) => {
        await Bun.write(destination, "dmg-bytes");
        return { sha256: "b".repeat(64), bytes: 1234 };
      },
      verifyDownloads: false,
    });
    await manager.check();
    const snapshot = await manager.downloadAndInstall();
    expect(snapshot.phase).toBe("error");
    expect(snapshot.error?.code).toBe("update.checksum_mismatch");
  });

  test("surfaces installer failures and does not mark the update installed", async () => {
    const { manager } = makeManager({
      installer: async () => {
        throw new Error("没有权限更新应用");
      },
      verifyDownloads: false,
    });
    await manager.check();
    const snapshot = await manager.downloadAndInstall();
    expect(snapshot.phase).toBe("error");
    expect(snapshot.error?.code).toBe("internal");
    expect(snapshot.error?.message).toContain("没有权限");
    expect(snapshot.installedVersion).toBeNull();
  });

  test("runs an automatic check after the startup delay", async () => {
    let loads = 0;
    const { manager } = makeManager({
      autoCheck: true,
      startupDelayMs: 5,
      intervalMs: 60_000,
      feedLoader: async () => {
        loads += 1;
        return parseFeed(validFeed);
      },
    });
    manager.start();
    await new Promise((resolve) => setTimeout(resolve, 40));
    manager.stop();
    expect(loads).toBe(1);
    expect(manager.snapshot().phase).toBe("available");
  });
});
