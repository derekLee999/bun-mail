#!/usr/bin/env bun
/**
 * Publishes the already prepared, committed and built Bun Mail release.
 *
 * Usage:
 *   bun run release:publish [--dry-run] [--notes-file <path>]
 *
 * Preconditions: the tree is clean, HEAD is pushed to origin/main, the
 * production build exists in dist/release, and version:check passes. The
 * script tags vYY.MM.PATCH (if needed), creates or resumes the GitHub
 * Release, uploads the notarized DMG and latest.json, and verifies that the
 * public latest.json points at this version. It never bumps the version, so
 * retrying a failed publish cannot consume another release number.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { APP_VERSION } from "../shared/version.ts";
import { formatCalVer, nextVersionFromTags, parseCalVer, releaseMonth, RELEASE_TIMEZONE } from "./calver.ts";

const ROOT = resolve(import.meta.dir, "..");

interface CommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function run(args: string[]): CommandResult {
  const result = Bun.spawnSync(args, { cwd: ROOT });
  return {
    ok: result.success,
    stdout: result.stdout.toString().trim(),
    stderr: result.stderr.toString().trim(),
  };
}

function git(args: string[]): CommandResult {
  return run(["git", ...args]);
}

function gh(args: string[]): CommandResult {
  return run(["gh", ...args]);
}

function fail(message: string): never {
  throw new Error(message);
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) fail(`${name} 需要一个参数`);
  return value;
}

function repoFromRemote(remoteUrl: string): string {
  const match = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(remoteUrl);
  if (!match) fail(`无法从 origin 推断 GitHub 仓库: ${remoteUrl}`);
  return `${match[1]}/${match[2]}`;
}

function readFeed(path: string): Record<string, any> {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
  } catch (error) {
    fail(`无法读取 ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0] ?? "publish";
  if (command === "--help" || command === "-h" || command === "help") {
    console.log(
      [
        "用法: bun run release:publish [--dry-run] [--notes-file <path>]",
        "",
        "请先运行 bun run version:bump、构建 scripts/build-production-app.sh、",
        "提交并推送 main，再执行本脚本。默认发布说明为 docs/releases/<版本>.md。",
        "脚本可重复执行（发布失败后再次运行可补齐资产），不会递增版本号。",
      ].join("\n"),
    );
    return;
  }
  if (command !== "publish") fail(`未知命令: ${command}（使用 --help 查看用法）`);
  const dryRun = args.includes("--dry-run");
  const notesOption = option(args, "--notes-file");

  const version = APP_VERSION;
  const parsed = parseCalVer(version);
  if (!parsed || formatCalVer(parsed) !== version) {
    fail(`APP_VERSION 不是规范 CalVer: ${version}`);
  }
  const tag = `v${version}`;

  const versionCheck = run([process.execPath, join(ROOT, "scripts", "version.ts"), "check"]);
  if (!versionCheck.ok) fail(`版本检查失败:\n${versionCheck.stderr || versionCheck.stdout}`);

  const outDir = join(ROOT, "dist", "release");
  const dmgPath = join(outDir, `Bun-Mail-${version}.dmg`);
  const feedPath = join(outDir, "latest.json");
  if (!existsSync(dmgPath)) fail(`找不到已构建的 DMG: ${dmgPath}`);
  if (!existsSync(feedPath)) fail(`找不到更新清单: ${feedPath}`);

  const feed = readFeed(feedPath);
  if (feed.version !== version) {
    fail(`latest.json 的版本是 ${feed.version}，不是 ${version}；请重新构建`);
  }
  const expectedSuffix = `/releases/download/${tag}/Bun-Mail-${version}.dmg`;
  if (typeof feed.download?.url !== "string" || !feed.download.url.endsWith(expectedSuffix)) {
    fail(`latest.json 的下载地址不符合 ${tag} / Bun-Mail-${version}.dmg`);
  }
  const dmgBytes = readFileSync(dmgPath);
  const dmgSize = statSync(dmgPath).size;
  const dmgDigest = new Bun.CryptoHasher("sha256").update(dmgBytes).digest("hex");
  if (feed.download.size !== dmgSize || String(feed.download.sha256).toLowerCase() !== dmgDigest) {
    fail("latest.json 的大小或 SHA-256 与 DMG 不一致，请重新生成更新清单");
  }

  const notesPath = resolve(ROOT, notesOption ?? join("docs", "releases", `${version}.md`));
  if (!existsSync(notesPath)) fail(`找不到发布说明: ${notesPath}`);

  const status = git(["status", "--porcelain"]);
  if (!status.ok) fail(`git status 失败: ${status.stderr}`);
  if (status.stdout) fail(`工作区不干净，请先提交并推送改动:\n${status.stdout}`);
  const head = git(["rev-parse", "HEAD"]);
  if (!head.ok || !head.stdout) fail(`无法读取 HEAD: ${head.stderr}`);
  const remoteMain = git(["ls-remote", "origin", "refs/heads/main"]);
  if (!remoteMain.ok) fail(`无法读取 origin/main: ${remoteMain.stderr}`);
  const remoteHead = remoteMain.stdout.split(/\s+/)[0] ?? "";
  if (remoteHead !== head.stdout) {
    fail(`本地 HEAD ${head.stdout.slice(0, 7)} 尚未推送到 origin/main（远端 ${remoteHead.slice(0, 7) || "无"}）`);
  }

  const remoteUrl = git(["remote", "get-url", "origin"]);
  if (!remoteUrl.ok) fail(`无法读取 origin 地址: ${remoteUrl.stderr}`);
  const repo = repoFromRemote(remoteUrl.stdout);

  // A lightweight tag is used, matching the existing v0.3.0 and earlier tags.
  const localTag = git(["rev-list", "-n", "1", tag]);
  const localTagCommit = localTag.ok ? localTag.stdout : "";
  if (localTagCommit && localTagCommit !== head.stdout) {
    fail(`本地标签 ${tag} 指向 ${localTagCommit.slice(0, 7)}，不是 HEAD ${head.stdout.slice(0, 7)}`);
  }
  const remoteTag = git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`]);
  if (!remoteTag.ok) fail(`无法读取远端标签: ${remoteTag.stderr}`);
  let remoteTagCommit = "";
  for (const line of remoteTag.stdout.split("\n")) {
    if (!line) continue;
    const [sha, ref] = line.split(/\s+/);
    if (!sha || !ref) continue;
    if (ref === `refs/tags/${tag}^{}`) remoteTagCommit = sha;
    else if (!remoteTagCommit && ref === `refs/tags/${tag}`) remoteTagCommit = sha;
  }
  if (remoteTagCommit && remoteTagCommit !== head.stdout) {
    fail(`远端标签 ${tag} 指向 ${remoteTagCommit.slice(0, 7)}，不是 HEAD ${head.stdout.slice(0, 7)}`);
  }
  if (!remoteTagCommit) {
    // A new tag is being published now. Its version must be the one today's
    // release date produces; retrying an existing tag is exempt below.
    const allTags = git(["ls-remote", "--tags", "--refs", "origin"]);
    if (!allTags.ok) fail(`无法读取远端标签: ${allTags.stderr || allTags.stdout}`);
    const remoteTagNames = allTags.stdout
      .split("\n")
      .map((line) => line.split("refs/tags/")[1] ?? "")
      .filter(Boolean);
    const expected = nextVersionFromTags(remoteTagNames, new Date());
    if (expected !== version) {
      const today = releaseMonth(new Date(), RELEASE_TIMEZONE).date;
      fail(
        `今天是 ${today}（${RELEASE_TIMEZONE}），按远端标签计算的下一个正式版本是 ${expected}，` +
          `而当前准备发布 ${version}；请在发布日重新运行 bun run version:bump 并重新构建`,
      );
    }
  }
  if (!remoteTagCommit) {
    if (!localTagCommit && !dryRun) {
      const created = git(["tag", tag, head.stdout]);
      if (!created.ok) fail(`创建标签 ${tag} 失败: ${created.stderr}`);
    }
    if (!dryRun) {
      const pushed = git(["push", "origin", `refs/tags/${tag}`]);
      if (!pushed.ok) {
        // A concurrent release may have pushed the same tag; accept only when
        // it points at the same commit.
        const recheck = git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`]);
        const target = recheck.stdout
          .split("\n")
          .map((line) => line.split(/\s+/))
          .find(([, ref]) => ref === `refs/tags/${tag}^{}` || ref === `refs/tags/${tag}`)?.[0];
        if (!recheck.ok || target !== head.stdout) {
          fail(`推送标签 ${tag} 失败: ${pushed.stderr || pushed.stdout}`);
        }
      }
    } else {
      if (!localTagCommit) console.log(`[dry-run] git tag ${tag} ${head.stdout}`);
      console.log(`[dry-run] git push origin refs/tags/${tag}`);
    }
  } else if (!localTagCommit && !dryRun) {
    // The tag already exists remotely at HEAD but not locally; record it too.
    git(["tag", tag, head.stdout]);
  }

  const existing = gh([
    "release",
    "view",
    tag,
    "--json",
    "url,isDraft,isPrerelease,assets,tagName,name",
  ]);
  if (existing.ok) {
    const data = JSON.parse(existing.stdout) as {
      url?: string;
      isDraft?: boolean;
      isPrerelease?: boolean;
    };
    if (data.isDraft || data.isPrerelease) {
      fail(`Release ${tag} 已存在但是草稿/预发布，请先在 GitHub 确认后再重试`);
    }
    if (dryRun) {
      console.log(`[dry-run] gh release upload ${tag} "${dmgPath}" "${feedPath}" --clobber`);
      console.log(`[dry-run] gh release edit ${tag} --title "Bun Mail ${version}" --notes-file "${notesPath}" --latest`);
    } else {
      const uploaded = gh(["release", "upload", tag, dmgPath, feedPath, "--clobber"]);
      if (!uploaded.ok) fail(`上传 Release 资产失败: ${uploaded.stderr || uploaded.stdout}`);
      const edited = gh([
        "release",
        "edit",
        tag,
        "--title",
        `Bun Mail ${version}`,
        "--notes-file",
        notesPath,
        "--latest",
      ]);
      if (!edited.ok) fail(`更新 Release 信息失败: ${edited.stderr || edited.stdout}`);
    }
  } else if (dryRun) {
    console.log(
      `[dry-run] gh release create ${tag} "${dmgPath}" "${feedPath}" --verify-tag --title "Bun Mail ${version}" --notes-file "${notesPath}" --latest`,
    );
  } else {
    const created = gh([
      "release",
      "create",
      tag,
      dmgPath,
      feedPath,
      "--verify-tag",
      "--title",
      `Bun Mail ${version}`,
      "--notes-file",
      notesPath,
      "--latest",
    ]);
    if (!created.ok) fail(`创建 GitHub Release 失败: ${created.stderr || created.stdout}`);
  }

  if (dryRun) {
    console.log("dry-run 通过：未创建标签或修改 GitHub Release。");
    return;
  }

  const released = gh([
    "release",
    "view",
    tag,
    "--json",
    "url,isDraft,isPrerelease,assets,tagName,name",
  ]);
  if (!released.ok) fail(`无法验证刚发布的 Release: ${released.stderr || released.stdout}`);
  const release = JSON.parse(released.stdout) as {
    url?: string;
    isDraft?: boolean;
    isPrerelease?: boolean;
    assets?: Array<{ name: string }>;
  };
  const names = new Set((release.assets ?? []).map((asset) => asset.name));
  for (const assetName of [`Bun-Mail-${version}.dmg`, "latest.json"]) {
    if (!names.has(assetName)) fail(`GitHub Release 缺少资产 ${assetName}`);
  }
  if (release.isDraft || release.isPrerelease) fail("GitHub Release 仍是草稿或预发布状态");

  const latest = gh(["api", `repos/${repo}/releases/latest`, "--jq", ".tag_name"]);
  if (!latest.ok || latest.stdout.trim() !== tag) {
    fail(`GitHub 的 Latest Release 不是 ${tag}（得到 ${latest.stdout || "空"}）`);
  }

  // Verify the URL the app actually reads. GitHub can take a few seconds to
  // redirect latest/download to the newly published release.
  const publicFeed = `https://github.com/${repo}/releases/latest/download/latest.json`;
  let verified = false;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const response = await fetch(publicFeed, { cache: "no-store" });
      if (response.ok) {
        const payload = (await response.json()) as { version?: string };
        if (payload.version === version) {
          verified = true;
          break;
        }
      }
    } catch {
      // Retry below; propagation can take a moment.
    }
    await Bun.sleep(2_000);
  }
  if (!verified) fail(`发布已创建，但 ${publicFeed} 尚未返回版本 ${version}`);

  console.log(`已发布 ${tag}: ${release.url ?? ""}`);
  console.log(`公开更新清单已验证: ${publicFeed}`);
  console.log(`资产: Bun-Mail-${version}.dmg, latest.json`);
}

main().catch((error) => {
  console.error(`错误: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
