import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  AutostartError,
  autostartPlistPath,
  getAutostartStatus,
  setAutostartEnabled,
} from "../src/autostart.ts";

const macos = process.platform === "darwin";
const tempDirs: string[] = [];

/**
 * `launchctl bootout` runs against a session that cannot exist, so a test can
 * never unload the developer's real login item when it is enabled.
 */
const SAFE_UID = 0;

function makeTempDir(prefix = "bunmail-autostart-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeAppBundle(root: string, name = "Bun Mail.app"): string {
  const bundle = join(root, name);
  mkdirSync(join(bundle, "Contents"), { recursive: true });
  return bundle;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("autostart", () => {
  test("is off by default and unsupported without a packaged app bundle", () => {
    const homeDir = makeTempDir();
    expect(getAutostartStatus({ homeDir, appBundlePath: null, uid: SAFE_UID })).toEqual({
      enabled: false,
      supported: false,
      bundlePath: null,
      reason: { code: "autostart.bundle_required" },
    });
    expect(existsSync(autostartPlistPath(homeDir))).toBe(false);
  });

  test("reports non-macOS platforms as unsupported", () => {
    const homeDir = makeTempDir();
    const status = getAutostartStatus({
      homeDir,
      appBundlePath: "/Applications/Bun Mail.app",
      platform: "linux",
      uid: SAFE_UID,
    });
    expect(status.supported).toBe(false);
    expect(status.reason).toEqual({ code: "autostart.macos_only" });
  });

  test("enabling without a bundle is rejected", () => {
    const homeDir = makeTempDir();
    expect(() =>
      setAutostartEnabled(true, { homeDir, appBundlePath: null, uid: SAFE_UID }),
    ).toThrow(AutostartError);
    expect(existsSync(autostartPlistPath(homeDir))).toBe(false);
  });

  test.skipIf(!macos)("writes a launch agent that opens the bundle at login", () => {
    const root = makeTempDir();
    const homeDir = join(root, "home");
    const bundlePath = makeAppBundle(root);
    const options = { homeDir, appBundlePath: bundlePath, uid: SAFE_UID };

    const before = getAutostartStatus(options);
    expect(before).toEqual({
      enabled: false,
      supported: true,
      bundlePath,
      reason: null,
    });

    const status = setAutostartEnabled(true, options);
    expect(status.enabled).toBe(true);
    expect(status.supported).toBe(true);
    expect(status.bundlePath).toBe(bundlePath);

    const plistPath = autostartPlistPath(homeDir);
    expect(existsSync(plistPath)).toBe(true);
    const plist = readFileSync(plistPath, "utf8");
    expect(plist).toContain("<string>com.bunmail.desktop</string>");
    expect(plist).toContain("<string>/usr/bin/open</string>");
    expect(plist).toContain(`<string>${bundlePath}</string>`);
    expect(plist).toContain("<key>RunAtLoad</key>");
    expect(plist).toContain("<string>Aqua</string>");

    // No temporary file may survive the atomic write.
    expect(readdirSync(dirname(plistPath)).filter((name) => name.endsWith(".tmp"))).toEqual(
      [],
    );
    expect(getAutostartStatus(options).enabled).toBe(true);
  });

  test.skipIf(!macos)("escapes XML characters in the bundle path", () => {
    const root = makeTempDir();
    const homeDir = join(root, "home");
    const bundlePath = makeAppBundle(root, "Bun & Mail 'Beta'.app");
    const options = { homeDir, appBundlePath: bundlePath, uid: SAFE_UID };

    setAutostartEnabled(true, options);

    const plist = readFileSync(autostartPlistPath(homeDir), "utf8");
    expect(plist).toContain("Bun &amp; Mail &apos;Beta&apos;.app");
    // plutil -lint runs inside the setter; a malformed plist would have thrown.
    expect(getAutostartStatus(options).enabled).toBe(true);
  });

  test.skipIf(!macos)("enabling twice keeps one valid login item", () => {
    const root = makeTempDir();
    const homeDir = join(root, "home");
    const bundlePath = makeAppBundle(root);
    const options = { homeDir, appBundlePath: bundlePath, uid: SAFE_UID };

    setAutostartEnabled(true, options);
    const status = setAutostartEnabled(true, options);

    expect(status.enabled).toBe(true);
    expect(readdirSync(dirname(autostartPlistPath(homeDir)))).toEqual([
      "com.bunmail.desktop.plist",
    ]);
  });

  test.skipIf(!macos)("disabling removes the login item", () => {
    const root = makeTempDir();
    const homeDir = join(root, "home");
    const bundlePath = makeAppBundle(root);
    const options = { homeDir, appBundlePath: bundlePath, uid: SAFE_UID };

    setAutostartEnabled(true, options);
    const status = setAutostartEnabled(false, options);

    expect(status.enabled).toBe(false);
    expect(existsSync(autostartPlistPath(homeDir))).toBe(false);
    expect(getAutostartStatus(options).enabled).toBe(false);
  });

  test.skipIf(!macos)("disabling cleans up a leftover item without a running bundle", () => {
    const root = makeTempDir();
    const homeDir = join(root, "home");
    const bundlePath = makeAppBundle(root);
    setAutostartEnabled(true, { homeDir, appBundlePath: bundlePath, uid: SAFE_UID });

    // A dev server has no bundle path, but must still be able to undo the item.
    const status = setAutostartEnabled(false, {
      homeDir,
      appBundlePath: null,
      uid: SAFE_UID,
    });
    expect(status.enabled).toBe(false);
    expect(status.supported).toBe(false);
    expect(existsSync(autostartPlistPath(homeDir))).toBe(false);
  });

  test.skipIf(!macos)("reports an existing item as enabled even outside the bundle", () => {
    const root = makeTempDir();
    const homeDir = join(root, "home");
    const bundlePath = makeAppBundle(root);
    setAutostartEnabled(true, { homeDir, appBundlePath: bundlePath, uid: SAFE_UID });

    const status = getAutostartStatus({
      homeDir,
      appBundlePath: null,
      uid: SAFE_UID,
    });
    expect(status.enabled).toBe(true);
    expect(status.supported).toBe(false);
    expect(status.reason).toEqual({ code: "autostart.bundle_required" });
  });
});