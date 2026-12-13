#!/usr/bin/env bun
/**
 * Writes the update feed published with every release.
 *
 * The generated `latest.json` is uploaded as a GitHub Release asset; the app
 * reads it through
 *   https://github.com/<owner>/<repo>/releases/latest/download/latest.json
 * which redirects to the newest published release (no API rate limits, no
 * credentials needed for a public repository).
 *
 * This script also creates a versioned copy of the DMG (`Bun-Mail-<version>.dmg`)
 * so the release asset name matches `download.url` in the feed — GitHub
 * replaces spaces in asset names, so uploading "Bun Mail.dmg" would not work.
 *
 * Usage:
 *   bun run scripts/make-update-feed.ts
 *   bun run scripts/make-update-feed.ts --dmg "dist/release/Bun Mail.dmg" \
 *       --out dist/release/latest.json --repo owner/name --notes-file notes.md
 */

import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = join(import.meta.dir, "..");

interface Options {
  dmgPath: string;
  outPath: string;
  repo: string;
  version: string;
  notesFile: string | null;
}

function readOption(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} 需要一个参数`);
  return value;
}

function readVersion(): string {
  const config = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
  const version = String(config.version ?? "").trim();
  if (!version) throw new Error("tauri.conf.json 缺少 version");
  return version;
}

function readBuildNumber(): number | null {
  const path = join(root, "BUILD_NUMBER");
  if (!existsSync(path)) return null;
  const value = Number.parseInt(readFileSync(path, "utf8").trim(), 10);
  return Number.isFinite(value) ? value : null;
}

/** owner/name from the git remote (https or ssh). */
function readRepo(): string {
  const remote = Bun.spawnSync(["git", "remote", "get-url", "origin"], { cwd: root });
  const url = remote.success ? remote.stdout.toString().trim() : "";
  const match = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url);
  if (!match) throw new Error("无法从 git remote 推断 GitHub 仓库，请用 --repo owner/name 指定");
  return `${match[1]}/${match[2]}`;
}

function parseOptions(argv: string[]): Options {
  return {
    dmgPath: resolve(root, readOption(argv, "--dmg") ?? join("dist", "release", "Bun Mail.dmg")),
    outPath: resolve(root, readOption(argv, "--out") ?? join("dist", "release", "latest.json")),
    repo: readOption(argv, "--repo") ?? readRepo(),
    version: readOption(argv, "--version") ?? readVersion(),
    notesFile: readOption(argv, "--notes-file") ?? null,
  };
}

function hashFile(filePath: string): { digest: string; size: number } {
  const bytes = readFileSync(filePath);
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(bytes);
  return { digest: hasher.digest("hex"), size: bytes.byteLength };
}

/** Hard-links (or copies) the DMG under its release-asset name. */
function writeVersionedAsset(dmgPath: string, version: string): string {
  const target = join(dirname(dmgPath), `Bun-Mail-${version}.dmg`);
  // A release build already names the DMG after the version; copying it onto
  // itself would delete it first and leave nothing behind.
  if (resolve(target) === resolve(dmgPath)) return target;
  rmSync(target, { force: true });
  try {
    linkSync(dmgPath, target);
  } catch {
    copyFileSync(dmgPath, target);
  }
  return target;
}

function main(): void {
  const options = parseOptions(process.argv.slice(2));
  if (!existsSync(options.dmgPath)) {
    throw new Error(`找不到 DMG：${options.dmgPath}（先运行 scripts/build-production-app.sh）`);
  }
  if (!/^[^/\s]+\/[^/\s]+$/.test(options.repo)) {
    throw new Error(`仓库格式应为 owner/name，收到：${options.repo}`);
  }

  const { version } = options;
  const tag = `v${version}`;
  const assetName = `Bun-Mail-${version}.dmg`;
  const { digest, size } = hashFile(options.dmgPath);
  const feed = {
    version,
    build: readBuildNumber(),
    publishedAt: new Date().toISOString(),
    notes: options.notesFile
      ? readFileSync(resolve(root, options.notesFile), "utf8").trim()
      : null,
    pageUrl: `https://github.com/${options.repo}/releases/tag/${tag}`,
    download: {
      url: `https://github.com/${options.repo}/releases/download/${tag}/${assetName}`,
      size,
      sha256: digest,
    },
  };

  mkdirSync(dirname(options.outPath), { recursive: true });
  writeFileSync(options.outPath, `${JSON.stringify(feed, null, 2)}\n`);

  const assetPath = writeVersionedAsset(options.dmgPath, version);
  console.log(`✓ ${options.outPath}`);
  console.log(`✓ ${assetPath}`);
  console.log(`  版本 ${version} · ${size} 字节 · sha256 ${digest}`);
  console.log(
    `  发布：gh release create ${tag} "${assetPath}" "${options.outPath}" --title "Bun Mail ${version}"`,
  );
}

try {
  main();
} catch (error) {
  console.error(`错误: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}