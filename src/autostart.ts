/**
 * Launch at login for the packaged macOS app.
 *
 * macOS has no scoped per-app API for "open at login" outside ServiceManagement,
 * which needs an Objective-C bridge. A per-user LaunchAgent that opens the
 * bundle is the same mechanism the official autostart plugins use: no extra
 * permission prompt, and the whole state is one plist under
 * `~/Library/LaunchAgents`. Removing that file (and unloading the job) is a
 * complete undo, so the OS stays the single source of truth — no copy of the
 * preference in SQLite that could disagree with what login actually does.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { AutostartStatus } from "../shared/types.ts";

export type { AutostartStatus };

/** Bundle identifier, also used as the LaunchAgent label and file name. */
export const AUTOSTART_LABEL = "com.bunmail.desktop";
export const AUTOSTART_PLIST_NAME = `${AUTOSTART_LABEL}.plist`;

export class AutostartError extends Error {}

export interface AutostartOptions {
  /** Home directory that owns the LaunchAgents folder. */
  homeDir?: string;
  /** Absolute path of the running `.app` bundle, or null outside the bundle. */
  appBundlePath?: string | null;
  /** Current login session user, used to unload an already loaded job. */
  uid?: number;
  /** Test seam; defaults to the host platform. */
  platform?: NodeJS.Platform;
}

interface SupportCheck {
  supported: boolean;
  reason: string | null;
  bundlePath: string | null;
}

export function autostartPlistPath(homeDir: string = homedir()): string {
  return join(homeDir, "Library", "LaunchAgents", AUTOSTART_PLIST_NAME);
}

function checkSupport(options: AutostartOptions): SupportCheck {
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin") {
    return { supported: false, reason: "只有 macOS 支持开机自启", bundlePath: null };
  }
  const rawBundlePath = (options.appBundlePath ?? "").trim();
  const bundlePath = rawBundlePath ? resolve(rawBundlePath) : null;
  if (!bundlePath || !bundlePath.endsWith(".app") || !existsSync(bundlePath)) {
    return {
      supported: false,
      reason: "只有安装后的 Bun Mail.app 才能设置开机自启",
      bundlePath: null,
    };
  }
  return { supported: true, reason: null, bundlePath };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * `open` (rather than the inner executable) keeps LaunchServices in charge:
 * the app is registered with the Dock and the system's own single-instance
 * activation applies. `RunAtLoad` fires once per login, and without
 * `KeepAlive` quitting the app later does not relaunch it.
 */
function launchAgentPlist(bundlePath: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${AUTOSTART_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>/usr/bin/open</string>
        <string>${escapeXml(bundlePath)}</string>
    </array>
    <key>LimitLoadToSessionType</key>
    <string>Aqua</string>
    <key>RunAtLoad</key>
    <true/>
</dict>
</plist>
`;
}

function currentUid(uid?: number): number | null {
  if (typeof uid === "number") return uid;
  return typeof process.getuid === "function" ? process.getuid() : null;
}

/** Unload a previously registered job so disabling takes effect immediately. */
function bootoutLoadedJob(options: AutostartOptions): void {
  const uid = currentUid(options.uid);
  if (uid === null) return;
  // Not loaded (or already gone) exits non-zero; that is the expected case on
  // a fresh enable/disable and must not turn into a user-visible error.
  spawnSync("/bin/launchctl", ["bootout", `gui/${uid}/${AUTOSTART_LABEL}`], {
    stdio: "ignore",
    timeout: 5_000,
  });
}

/** Parse the plist with the system tool before trusting it at next login. */
function validatePlist(path: string): void {
  const result = spawnSync("/usr/bin/plutil", ["-lint", path], {
    encoding: "utf8",
    timeout: 5_000,
  });
  if (result.error || result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new AutostartError(
      `开机自启配置校验失败${detail ? `：${detail.split("\n")[0]}` : ""}`,
    );
  }
}

export function getAutostartStatus(options: AutostartOptions = {}): AutostartStatus {
  const homeDir = options.homeDir ?? homedir();
  const support = checkSupport(options);
  return {
    enabled: existsSync(autostartPlistPath(homeDir)),
    supported: support.supported,
    bundlePath: support.bundlePath,
    reason: support.reason,
  };
}

/**
 * Register or remove the login item. Enabling needs a packaged app bundle;
 * disabling always works so a leftover login item can be cleaned up even when
 * the current process (for example a dev server) could not have created it.
 */
export function setAutostartEnabled(
  enabled: boolean,
  options: AutostartOptions = {},
): AutostartStatus {
  const homeDir = options.homeDir ?? homedir();
  const plistPath = autostartPlistPath(homeDir);

  if (!enabled) {
    rmSync(plistPath, { force: true });
    bootoutLoadedJob(options);
    const support = checkSupport(options);
    return {
      enabled: false,
      supported: support.supported,
      bundlePath: support.bundlePath,
      reason: support.reason,
    };
  }

  const support = checkSupport(options);
  if (!support.supported || !support.bundlePath) {
    throw new AutostartError(support.reason ?? "当前环境不支持开机自启");
  }

  const launchAgentsDir = dirname(plistPath);
  mkdirSync(launchAgentsDir, { recursive: true, mode: 0o755 });

  // Write beside the target, validate there, then rename: a crash or a bad
  // document can never leave a half-written plist at the path login reads.
  const tempPath = `${plistPath}.${process.pid}.tmp`;
  try {
    writeFileSync(tempPath, launchAgentPlist(support.bundlePath), { mode: 0o644 });
    validatePlist(tempPath);
    renameSync(tempPath, plistPath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error instanceof AutostartError
      ? error
      : new AutostartError(
          `写入开机自启配置失败：${error instanceof Error ? error.message : String(error)}`,
        );
  }

  return {
    enabled: true,
    supported: true,
    bundlePath: support.bundlePath,
    reason: null,
  };
}