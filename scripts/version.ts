#!/usr/bin/env bun
/**
 * Bun Mail version tool.
 *
 * CalVer (YY.MM.PATCH) is described in docs/versioning.md. The single source
 * of truth is `shared/version.ts`; the packaging manifests are generated
 * copies that `sync` updates and `check` verifies.
 *
 * Usage:
 *   bun run scripts/version.ts current
 *   bun run scripts/version.ts next
 *   bun run scripts/version.ts bump
 *   bun run scripts/version.ts sync
 *   bun run scripts/version.ts check
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { formatCalVer, latestReleaseTag, nextCalVer, parseCalVer, releaseMonth, RELEASE_TIMEZONE } from "./calver.ts";

const ROOT = resolve(import.meta.dir, "..");
const VERSION_FILE = join(ROOT, "shared", "version.ts");
const VERSION_LINE = /^export const APP_VERSION = "([^"]+)";$/m;

function readText(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

function writeText(relativePath: string, content: string): void {
  writeFileSync(join(ROOT, relativePath), content);
}

/** Read and validate the canonical CalVer version. */
export function readVersionSource(): string {
  const version = readVersionText();
  const parsed = parseCalVer(version);
  if (!parsed || formatCalVer(parsed) !== version) {
    throw new Error(`shared/version.ts 的版本号不是规范 CalVer: ${version}`);
  }
  return version;
}

/** Read the stored version text, including a pre-CalVer value during migration. */
function readVersionText(): string {
  const content = readText("shared/version.ts");
  const match = VERSION_LINE.exec(content);
  if (!match) throw new Error("shared/version.ts 缺少 APP_VERSION");
  return match[1]!;
}

function writeVersionSource(version: string): void {
  const content = readText("shared/version.ts");
  if (!VERSION_LINE.test(content)) throw new Error("shared/version.ts 缺少 APP_VERSION");
  writeText(
    "shared/version.ts",
    content.replace(VERSION_LINE, `export const APP_VERSION = "${version}";`),
  );
}

function setPackageVersion(content: string, version: string): string {
  const parsed = JSON.parse(content) as Record<string, unknown>;
  parsed.version = version;
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

function setTauriVersion(content: string, version: string): string {
  const parsed = JSON.parse(content) as Record<string, unknown>;
  if (typeof parsed.version !== "string") throw new Error("src-tauri/tauri.conf.json 缺少顶层 version");
  const next = content.replace(/^(\s*"version"\s*:\s*")[^"]+(")/m, `$1${version}$2`);
  const updated = JSON.parse(next) as Record<string, unknown>;
  if (updated.version !== version) throw new Error("无法更新 src-tauri/tauri.conf.json 的 version");
  return next;
}

function setCargoTomlVersion(content: string, version: string): string {
  const start = content.indexOf("[package]");
  if (start < 0) throw new Error("src-tauri/Cargo.toml 缺少 [package]");
  const nextSection = content.indexOf("\n[", start + "[package]".length);
  const end = nextSection < 0 ? content.length : nextSection;
  const section = content.slice(start, end);
  const pattern = /^version\s*=\s*"[^"]*"/m;
  if (!pattern.test(section)) throw new Error("src-tauri/Cargo.toml 的 [package] 缺少 version");
  const updated = section.replace(pattern, `version = "${version}"`);
  return content.slice(0, start) + updated + content.slice(end);
}

function setCargoLockVersion(content: string, version: string): string {
  const pattern = /(\[\[package\]\]\s*\nname = "bun-mail"\s*\nversion = ")[^"]+(")/;
  if (!pattern.test(content)) throw new Error("src-tauri/Cargo.lock 缺少 bun-mail 包版本");
  return content.replace(pattern, `$1${version}$2`);
}

type ManifestTransform = (content: string, version: string) => string;

const MANIFESTS: Array<{ path: string; transform: ManifestTransform }> = [
  { path: "package.json", transform: setPackageVersion },
  { path: "src-tauri/tauri.conf.json", transform: setTauriVersion },
  { path: "src-tauri/Cargo.toml", transform: setCargoTomlVersion },
  { path: "src-tauri/Cargo.lock", transform: setCargoLockVersion },
];

function derivedVersion(relativePath: string, content: string): string | null {
  if (relativePath === "package.json" || relativePath === "src-tauri/tauri.conf.json") {
    try {
      const parsed = JSON.parse(content) as { version?: unknown };
      return typeof parsed.version === "string" ? parsed.version : null;
    } catch {
      return null;
    }
  }
  if (relativePath === "src-tauri/Cargo.toml") {
    const start = content.indexOf("[package]");
    if (start < 0) return null;
    const nextSection = content.indexOf("\n[", start + "[package]".length);
    const section = content.slice(start, nextSection < 0 ? content.length : nextSection);
    return /^version\s*=\s*"([^"]*)"/m.exec(section)?.[1] ?? null;
  }
  if (relativePath === "src-tauri/Cargo.lock") {
    return /\[\[package\]\]\s*\nname = "bun-mail"\s*\nversion = "([^"]*)"/.exec(content)?.[1] ?? null;
  }
  return null;
}

function syncManifests(version: string): void {
  for (const manifest of MANIFESTS) {
    const current = readText(manifest.path);
    const next = manifest.transform(current, version);
    if (next !== current) writeText(manifest.path, next);
  }
}

function checkVersions(): string[] {
  const errors: string[] = [];
  let source: string;
  try {
    source = readVersionSource();
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  for (const manifest of MANIFESTS) {
    const original = readText(manifest.path);
    const current = derivedVersion(manifest.path, original);
    if (current !== source) {
      errors.push(`${manifest.path}: version ${current ?? "缺失"} ≠ shared/version.ts ${source}`);
      continue;
    }
    try {
      const expected = manifest.transform(original, source);
      if (expected !== original) {
        errors.push(`${manifest.path}: 版本字段格式与脚本不同步（运行 bun run version:sync）`);
      }
    } catch (error) {
      errors.push(`${manifest.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const config = readText("src/config.ts");
  if (!config.includes('from "../shared/version.ts"') || /export const APP_VERSION\s*=/.test(config)) {
    errors.push("src/config.ts 应从 shared/version.ts 导入 APP_VERSION，而不是再写一份字面量");
  }
  return errors;
}

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function git(args: string[]): GitResult {
  const result = Bun.spawnSync(["git", ...args], { cwd: ROOT });
  return {
    ok: result.success,
    stdout: result.stdout.toString().trim(),
    stderr: result.stderr.toString().trim(),
  };
}

/**
 * Released tags on origin. Local tags are used only when origin cannot be
 * reached; the publish step re-checks the remote tag before creating it.
 */
function readReleaseTags(): string[] {
  const remote = git(["ls-remote", "--tags", "--refs", "origin"]);
  if (remote.ok) {
    return remote.stdout
      .split("\n")
      .map((line) => line.split("refs/tags/")[1] ?? "")
      .filter(Boolean);
  }
  const local = git(["tag", "--list"]);
  if (!local.ok) throw new Error(`无法读取 Git 标签: ${local.stderr || remote.stderr}`);
  console.warn("无法读取 origin 的标签，暂用本地标签计算版本；联网后请再确认。");
  return local.stdout.split("\n").filter(Boolean);
}

function cmdNext(): void {
  const tags = readReleaseTags();
  const last = latestReleaseTag(tags);
  const now = new Date();
  const next = nextCalVer(last, now);
  const date = releaseMonth(now, RELEASE_TIMEZONE);
  console.log(next);
  console.error(
    `最近正式标签: ${last ?? "无"}；发布日期（${RELEASE_TIMEZONE}）: ${date.date}`,
  );
}

function cmdBump(): void {
  const before = readVersionText();
  const tags = readReleaseTags();
  const last = latestReleaseTag(tags);
  const now = new Date();
  const next = nextCalVer(last, now);
  if (tags.includes(`v${next}`)) {
    throw new Error(`标签 v${next} 已存在，不能重复使用；请先更新标签信息。`);
  }
  const date = releaseMonth(now, RELEASE_TIMEZONE);

  if (before === next) {
    syncManifests(next);
    console.log(
      `版本已是 ${next}（发布日期 ${date.date}，${RELEASE_TIMEZONE}；最近正式标签 ${last ?? "无"}）`,
    );
    return;
  }

  writeVersionSource(next);
  syncManifests(next);
  console.log(
    `版本 ${before} -> ${next}（发布日期 ${date.date}，${RELEASE_TIMEZONE}；最近正式标签 ${last ?? "无"}）`,
  );
}

function main(): void {
  const command = process.argv[2] ?? "current";
  switch (command) {
    case "current":
      console.log(readVersionText());
      return;
    case "next":
      cmdNext();
      return;
    case "bump":
      cmdBump();
      return;
    case "sync": {
      const version = readVersionSource();
      syncManifests(version);
      console.log(`已同步清单版本 ${version}`);
      return;
    }
    case "check": {
      const errors = checkVersions();
      if (errors.length > 0) {
        for (const error of errors) console.error(`✗ ${error}`);
        process.exit(1);
      }
      console.log(`版本检查通过: ${readVersionSource()}`);
      return;
    }
    case "--help":
    case "-h":
    case "help":
      console.log(
        "用法: bun run version:<current|next|bump|sync|check>（或 bun run scripts/version.ts <命令>）",
      );
      return;
    default:
      console.error(`未知命令: ${command}`);
      process.exit(1);
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(`错误: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
