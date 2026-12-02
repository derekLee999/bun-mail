import { mkdirSync, copyFileSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const distDir = join(root, "dist");
const outfile = join(distDir, "bun-mail-server");

console.log("› compiling Bun sidecar…");
const build = Bun.spawn(
  ["bun", "build", "--compile", "--minify", "src/main.ts", "--outfile", outfile],
  { cwd: root, stdout: "inherit", stderr: "inherit" },
);
const code = await build.exited;
if (code !== 0) throw new Error(`bun build failed with exit code ${code}`);

const versionText = await new Response(
  Bun.spawn(["rustc", "-vV"], { stdout: "pipe" }).stdout,
).text();
const triple = versionText.match(/^host:\s*(\S+)$/m)?.[1];
if (!triple) throw new Error("could not determine Rust host triple from rustc -vV");

const binDir = join(root, "src-tauri", "binaries");
mkdirSync(binDir, { recursive: true });
const target = join(binDir, `bun-mail-server-${triple}`);
copyFileSync(outfile, target);
chmodSync(target, 0o755);

if (!existsSync(target)) throw new Error("sidecar copy failed");
console.log(`✓ sidecar ready: src-tauri/binaries/bun-mail-server-${triple}`);