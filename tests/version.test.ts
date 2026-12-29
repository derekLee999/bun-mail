import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_VERSION } from "../shared/version.ts";
import { APP_VERSION as CONFIG_VERSION } from "../src/config.ts";
import { formatCalVer, parseCalVer } from "../scripts/calver.ts";

const root = join(import.meta.dir, "..");

function read(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

describe("single version source", () => {
  test("shared/version.ts is a canonical CalVer without a v prefix", () => {
    const parsed = parseCalVer(APP_VERSION);
    expect(parsed).not.toBeNull();
    expect(formatCalVer(parsed!)).toBe(APP_VERSION);
    expect(CONFIG_VERSION).toBe(APP_VERSION);
  });

  test("the packaging manifests carry the same version", () => {
    const pkg = JSON.parse(read("package.json")) as { version?: string; scripts?: Record<string, string> };
    expect(pkg.version).toBe(APP_VERSION);
    for (const script of ["version:bump", "version:sync", "version:check", "release:publish"]) {
      expect(typeof pkg.scripts?.[script]).toBe("string");
    }

    const tauri = JSON.parse(read("src-tauri/tauri.conf.json")) as { version?: string };
    expect(tauri.version).toBe(APP_VERSION);

    const cargo = read("src-tauri/Cargo.toml");
    const packageSection = cargo.slice(0, cargo.indexOf("\n[", cargo.indexOf("[package]")));
    expect(/^version\s*=\s*"([^"]+)"/m.exec(packageSection)?.[1]).toBe(APP_VERSION);

    const lock = read("src-tauri/Cargo.lock");
    expect(
      /\[\[package\]\]\s*\nname = "bun-mail"\s*\nversion = "([^"]+)"/.exec(lock)?.[1],
    ).toBe(APP_VERSION);
  });

  test("src/config.ts imports the shared version instead of defining a literal", () => {
    const config = read("src/config.ts");
    expect(config).toContain('from "../shared/version.ts"');
    expect(config).not.toMatch(/export const APP_VERSION\s*=/);
  });
});
