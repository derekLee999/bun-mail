/**
 * Downloads a release DMG, checks that it is a notarized Bun Mail build, and
 * installs it over the running app bundle.
 *
 * Installing means: mount the DMG read-only, verify the mounted app, copy it
 * next to the current bundle, swap it into place, and unmount. The running
 * process keeps working from the old (unlinked) files, so the UI asks the
 * shell to relaunch when the swap is done.
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import type { ErrorParams } from "../../shared/errors.ts";
import { AppError } from "../errors.ts";
import type { UpdateFeedDownload } from "./feed.ts";

/**
 * Downloading, verifying or installing the update failed. It only ever reaches
 * the UI as `UpdateSnapshot.error`, so the HTTP status it carries is not used.
 */
export class UpdateInstallError extends AppError {
  constructor(code: string, params?: ErrorParams) {
    super(code, params);
    this.name = "UpdateInstallError";
  }
}

export interface DownloadProgress {
  received: number;
  total: number | null;
}

interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runTool(
  command: string,
  args: string[],
  options: { allowFailure?: boolean } = {},
): Promise<CommandResult> {
  const child = Bun.spawn([command, ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const code = await child.exited;
  if (code !== 0 && !options.allowFailure) {
    const detail = (stderr.trim() || stdout.trim()).split("\n")[0] ?? "";
    throw new UpdateInstallError("update.command_failed", {
      command,
      detail: detail || `exit code ${code}`,
    });
  }
  return { code, stdout, stderr };
}

/** Streams `download.url` to `destination`, hashing while writing. */
export async function downloadUpdate(
  download: UpdateFeedDownload,
  destination: string,
  onProgress?: (progress: DownloadProgress) => void,
  fetcher: typeof fetch = fetch,
): Promise<{ sha256: string; bytes: number }> {
  mkdirSync(dirname(destination), { recursive: true });

  let response: Response;
  try {
    response = await fetcher(download.url, {
      headers: { accept: "application/octet-stream", "user-agent": "BunMail" },
      redirect: "follow",
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new UpdateInstallError("update.download_failed", { detail: reason });
  }
  if (!response.ok) {
    throw new UpdateInstallError("update.download_http_error", { status: response.status });
  }
  if (!response.body) {
    throw new UpdateInstallError("update.download_empty");
  }

  const headerTotal = Number(response.headers.get("content-length") ?? "");
  const total = Number.isFinite(headerTotal) && headerTotal > 0 ? headerTotal : download.size;
  const hasher = new Bun.CryptoHasher("sha256");
  const writer = Bun.file(destination).writer();
  let received = 0;
  let lastFlush = 0;

  try {
    for await (const chunk of response.body) {
      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as ArrayBuffer);
      hasher.update(bytes);
      await writer.write(bytes);
      received += bytes.byteLength;
      if (received - lastFlush >= 8 * 1024 * 1024) {
        lastFlush = received;
        await writer.flush();
      }
      onProgress?.({ received, total });
    }
    await writer.end();
  } catch (error) {
    try {
      await writer.end();
    } catch {
      // the partial file is removed below
    }
    rmSync(destination, { force: true });
    const reason = error instanceof Error ? error.message : String(error);
    throw new UpdateInstallError("update.download_failed", { detail: reason });
  }

  onProgress?.({ received, total: total ?? received });
  return { sha256: hasher.digest("hex"), bytes: received };
}

/** Reads CFBundleShortVersionString from a mounted or installed .app bundle. */
export async function readBundleVersion(appPath: string): Promise<string | null> {
  const plist = join(appPath, "Contents", "Info.plist");
  if (!existsSync(plist)) return null;
  const result = await runTool(
    "/usr/bin/plutil",
    ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", plist],
    { allowFailure: true },
  );
  if (result.code !== 0) return null;
  const version = result.stdout.trim();
  return version || null;
}

/**
 * Gatekeeper check: a notarized DMG is "accepted" by spctl without network
 * access because the ticket is stapled. Anything else is refused so a broken
 * or tampered download never replaces the installed app.
 */
export async function verifyNotarizedDmg(dmgPath: string): Promise<void> {
  const result = await runTool(
    "/usr/sbin/spctl",
    ["--assess", "--type", "open", "--context", "context:primary-signature", "--verbose=2", dmgPath],
    { allowFailure: true },
  );
  if (result.code !== 0) {
    const detail = (result.stderr.trim() || result.stdout.trim()).split("\n").slice(-1)[0] ?? "";
    throw new UpdateInstallError("update.notarization_failed", {
      detail: detail || `exit code ${result.code}`,
    });
  }
}

async function verifyMountedApp(appPath: string): Promise<void> {
  const result = await runTool(
    "/usr/sbin/spctl",
    ["--assess", "--type", "execute", "--verbose=2", appPath],
    { allowFailure: true },
  );
  if (result.code !== 0) {
    throw new UpdateInstallError("update.gatekeeper_failed");
  }
}

/** Replaces `targetAppPath` with the .app contained in `dmgPath`. */
export async function installDmg(
  dmgPath: string,
  targetAppPath: string,
  options: { expectedVersion?: string | null; verify?: boolean } = {},
): Promise<void> {
  const verify = options.verify !== false;
  const mountPoint = mkdtempSync(join(tmpdir(), "bunmail-update-"));

  try {
    await runTool("/usr/bin/hdiutil", [
      "attach",
      "-nobrowse",
      "-readonly",
      "-noautoopen",
      "-mountpoint",
      mountPoint,
      dmgPath,
    ]);

    const apps = readdirSync(mountPoint).filter((entry) => entry.endsWith(".app"));
    if (!apps.length) {
      throw new UpdateInstallError("update.app_not_found");
    }
    const mountedApp = join(mountPoint, apps[0]);

    const mountedVersion = await readBundleVersion(mountedApp);
    if (options.expectedVersion && mountedVersion && mountedVersion !== options.expectedVersion) {
      throw new UpdateInstallError("update.version_mismatch", {
        installed: mountedVersion,
        expected: options.expectedVersion,
      });
    }
    if (verify) await verifyMountedApp(mountedApp);

    const parent = dirname(targetAppPath);
    const name = targetAppPath.slice(parent.length + 1);
    const staging = join(parent, `.${name}.updating`);
    const backup = join(parent, `.${name}.previous`);

    rmSync(staging, { recursive: true, force: true });
    rmSync(backup, { recursive: true, force: true });

    try {
      await runTool("/usr/bin/ditto", [mountedApp, staging]);
    } catch (error) {
      // The copy step's own failure keeps its raw tool output as the detail;
      // an `UpdateInstallError`'s message is only its code.
      const reason =
        error instanceof UpdateInstallError && typeof error.params?.detail === "string"
          ? error.params.detail
          : error instanceof Error
            ? error.message
            : String(error);
      throw new UpdateInstallError("update.install_dir_unwritable", { detail: reason });
    }
    await runTool("/usr/bin/xattr", ["-dr", "com.apple.quarantine", staging], {
      allowFailure: true,
    });

    if (existsSync(targetAppPath)) {
      renameSync(targetAppPath, backup);
    }
    try {
      renameSync(staging, targetAppPath);
    } catch (error) {
      if (existsSync(backup) && !existsSync(targetAppPath)) {
        renameSync(backup, targetAppPath);
      }
      throw error;
    }
    rmSync(backup, { recursive: true, force: true });

    const installedVersion = await readBundleVersion(targetAppPath);
    if (options.expectedVersion && installedVersion !== options.expectedVersion) {
      throw new UpdateInstallError("update.install_verify_failed");
    }
  } finally {
    await runTool("/usr/bin/hdiutil", ["detach", mountPoint], { allowFailure: true });
    rmSync(mountPoint, { recursive: true, force: true });
  }
}