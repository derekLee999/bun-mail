import { KEYCHAIN_SERVICE } from "../config.ts";

// Credentials never touch SQLite. They live in the macOS login keychain under
// a service name owned by this app, keyed by the account email.
async function runSecurity(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["security", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

export async function savePassword(email: string, password: string): Promise<void> {
  const result = await runSecurity([
    "add-generic-password",
    "-s",
    KEYCHAIN_SERVICE,
    "-a",
    email,
    "-w",
    password,
    "-U",
  ]);
  if (result.code !== 0) {
    throw new Error(`无法写入钥匙串: ${result.stderr.trim() || result.code}`);
  }
}

export async function getPassword(email: string): Promise<string> {
  const result = await runSecurity([
    "find-generic-password",
    "-s",
    KEYCHAIN_SERVICE,
    "-a",
    email,
    "-w",
  ]);
  if (result.code !== 0) {
    throw new Error(`钥匙串里找不到 ${email} 的密码`);
  }
  return result.stdout.replace(/\n$/, "");
}

export async function deletePassword(email: string): Promise<void> {
  await runSecurity(["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", email]);
}