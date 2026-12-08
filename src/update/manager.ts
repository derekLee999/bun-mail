/**
 * Update state machine shared by the menu item, the 6-hour timer and the
 * download button in the window title bar.
 *
 * The UI never talks to GitHub directly: it reads `/api/update` and receives
 * `{ type: "update" }` events over the existing SSE stream.
 */

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  isNewerVersion,
  loadUpdateFeed,
  type UpdateFeed,
} from "./feed.ts";
import {
  downloadUpdate,
  installDmg,
  verifyNotarizedDmg,
  type DownloadProgress,
} from "./installer.ts";
import { errorMessage, log } from "../util.ts";
import type { Notice } from "../../shared/errors.ts";
import type { UpdatePhase, UpdateSnapshot } from "../../shared/update.ts";
import { AppError, toNotice } from "../errors.ts";

export type { UpdatePhase, UpdateSnapshot };

export interface UpdateManagerOptions {
  currentVersion: string;
  appBundlePath: string | null;
  feedUrl: string;
  downloadDir: string;
  autoCheck?: boolean;
  intervalMs?: number;
  startupDelayMs?: number;
  verifyDownloads?: boolean;
  onSnapshot?: (snapshot: UpdateSnapshot) => void;
  /** Test seams. */
  feedLoader?: (url: string) => Promise<UpdateFeed>;
  downloader?: (
    download: UpdateFeed["download"],
    destination: string,
    onProgress?: (progress: DownloadProgress) => void,
  ) => Promise<{ sha256: string; bytes: number }>;
  installer?: typeof installDmg;
  notarizationVerifier?: (path: string) => Promise<void>;
}

const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_STARTUP_DELAY_MS = 5_000;
const PROGRESS_EMIT_INTERVAL_MS = 250;

export class UpdateManager {
  private readonly options: UpdateManagerOptions;
  private state: UpdateSnapshot;
  private feed: UpdateFeed | null = null;
  private busy: "check" | "install" | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: UpdateManagerOptions) {
    this.options = options;
    const canInstall = Boolean(
      options.appBundlePath &&
        options.appBundlePath.endsWith(".app") &&
        existsSync(options.appBundlePath),
    );
    this.state = {
      phase: "idle",
      currentVersion: options.currentVersion,
      latestVersion: null,
      notes: null,
      releaseUrl: null,
      checkedAt: null,
      progress: null,
      receivedBytes: null,
      totalBytes: null,
      installedVersion: null,
      canInstall,
      error: null,
    };
  }

  snapshot(): UpdateSnapshot {
    return { ...this.state };
  }

  /** Initial check shortly after launch, then every `intervalMs` (6 h). */
  start(): void {
    if (!this.options.autoCheck) return;
    if (this.startupTimer || this.intervalTimer) return;
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.check("auto");
    }, this.options.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS);
    this.intervalTimer = setInterval(() => {
      void this.check("auto");
    }, this.options.intervalMs ?? DEFAULT_INTERVAL_MS);
  }

  stop(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
  }

  async check(trigger: "manual" | "auto" = "manual"): Promise<UpdateSnapshot> {
    if (this.busy) return this.snapshot();
    this.busy = "check";
    this.set({
      phase: "checking",
      error: null,
      progress: null,
      receivedBytes: null,
      totalBytes: null,
    });

    try {
      const loader = this.options.feedLoader ?? ((url: string) => loadUpdateFeed(url));
      const feed = await loader(this.options.feedUrl);
      this.feed = feed;
      const checkedAt = new Date().toISOString();

      if (isNewerVersion(feed.version, this.state.currentVersion)) {
        this.set({
          phase: "available",
          latestVersion: feed.version,
          notes: feed.notes,
          releaseUrl: feed.pageUrl,
          checkedAt,
        });
        log("update", `发现新版本 ${feed.version}（当前 ${this.state.currentVersion}，${trigger}）`);
      } else {
        this.set({
          phase: "up-to-date",
          latestVersion: feed.version,
          notes: null,
          releaseUrl: null,
          checkedAt,
        });
        log("update", `已是最新版本（${this.state.currentVersion}，${trigger}）`);
      }
    } catch (error) {
      const message = errorMessage(error);
      this.set({ phase: "error", error: toNotice(error), checkedAt: new Date().toISOString() });
      log("update", `检查更新失败：${message}`);
    } finally {
      this.busy = null;
    }

    return this.snapshot();
  }

  /** Downloads the available DMG and swaps it in over the running app. */
  async downloadAndInstall(): Promise<UpdateSnapshot> {
    if (this.busy) return this.snapshot();

    const feed = this.feed;
    if (!feed || !this.state.latestVersion) {
      return this.fail({ code: "update.check_required" });
    }
    if (this.state.installedVersion === feed.version) {
      return this.snapshot();
    }
    const appBundlePath = this.options.appBundlePath;
    if (!this.state.canInstall || !appBundlePath || !existsSync(appBundlePath)) {
      return this.fail({ code: "update.install_unsupported" });
    }

    this.busy = "install";
    const destination = join(this.options.downloadDir, `Bun-Mail-${feed.version}.dmg`);
    let lastEmit = 0;
    const onProgress = (progress: DownloadProgress) => {
      const now = Date.now();
      const finished = progress.total !== null && progress.received >= progress.total;
      if (!finished && now - lastEmit < PROGRESS_EMIT_INTERVAL_MS) return;
      lastEmit = now;
      this.set({
        progress:
          progress.total && progress.total > 0
            ? Math.min(1, progress.received / progress.total)
            : null,
        receivedBytes: progress.received,
        totalBytes: progress.total,
      });
    };

    try {
      mkdirSync(this.options.downloadDir, { recursive: true });
      rmSync(destination, { force: true });
      this.set({
        phase: "downloading",
        error: null,
        progress: 0,
        receivedBytes: 0,
        totalBytes: feed.download.size,
        latestVersion: feed.version,
      });

      const downloader = this.options.downloader ?? downloadUpdate;
      const result = await downloader(feed.download, destination, onProgress);

      if (feed.download.sha256 && result.sha256.toLowerCase() !== feed.download.sha256) {
        throw new AppError("update.checksum_mismatch");
      }
      if (feed.download.size && result.bytes !== feed.download.size) {
        throw new AppError("update.size_mismatch");
      }

      this.set({
        phase: "installing",
        progress: 1,
        receivedBytes: result.bytes,
        totalBytes: result.bytes,
      });

      const verify = this.options.verifyDownloads !== false;
      if (verify) {
        const verifier = this.options.notarizationVerifier ?? verifyNotarizedDmg;
        await verifier(destination);
      }
      const installer = this.options.installer ?? installDmg;
      await installer(destination, appBundlePath, {
        expectedVersion: feed.version,
        verify,
      });

      rmSync(destination, { force: true });
      this.set({
        phase: "installed",
        installedVersion: feed.version,
        progress: null,
        receivedBytes: null,
        totalBytes: null,
      });
      log("update", `新版本 ${feed.version} 已安装，等待重启`);
    } catch (error) {
      rmSync(destination, { force: true });
      const message = errorMessage(error);
      this.set({
        phase: "error",
        error: toNotice(error),
        progress: null,
        receivedBytes: null,
        totalBytes: null,
      });
      log("update", `安装更新失败：${message}`);
    } finally {
      this.busy = null;
    }

    return this.snapshot();
  }

  /** Clears an error so the title-bar message disappears. */
  dismiss(): UpdateSnapshot {
    if (this.state.phase !== "error") return this.snapshot();
    this.set({ phase: "idle", error: null, progress: null, receivedBytes: null, totalBytes: null });
    return this.snapshot();
  }

  private fail(notice: Notice): UpdateSnapshot {
    this.set({ phase: "error", error: notice, progress: null });
    log("update", notice.code);
    return this.snapshot();
  }

  private set(patch: Partial<UpdateSnapshot>): void {
    this.state = { ...this.state, ...patch };
    this.options.onSnapshot?.(this.snapshot());
  }
}