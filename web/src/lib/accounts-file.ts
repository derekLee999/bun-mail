/**
 * Native `.bmail` file panels.
 *
 * The desktop shell owns the macOS open/save panels and the actual file write,
 * mirroring how avatar picking avoids touching the filesystem from the web
 * layer. A plain browser falls back to an `<input type="file">` and a Blob
 * download so the feature also works during Vite development.
 */

import { BMAIL_MAX_FILE_BYTES } from "@shared/bmail";
import { tauriInvoke } from "./native.ts";

export interface PickedAccountsFile {
  name: string;
  content: string;
  size: number;
}

export interface SavedAccountsFile {
  name: string;
  path: string;
  size: number;
}

function checkSize(size: number): void {
  if (size > BMAIL_MAX_FILE_BYTES) {
    throw new Error("备份文件超过 32 MB，无法处理");
  }
}

export async function pickAccountsFile(): Promise<PickedAccountsFile | null> {
  const invoke = tauriInvoke();
  if (invoke) {
    const picked = (await invoke("pick_accounts_file")) as PickedAccountsFile | null;
    if (!picked) return null;
    checkSize(picked.size);
    return picked;
  }

  return new Promise<PickedAccountsFile | null>((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".bmail,application/json";
    input.style.position = "fixed";
    input.style.left = "-9999px";
    let settled = false;
    const finish = (file: File | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      if (!file) {
        resolve(null);
        return;
      }
      if (file.size > BMAIL_MAX_FILE_BYTES) {
        reject(new Error("备份文件超过 32 MB，无法导入"));
        return;
      }
      void file
        .text()
        .then((content) => resolve({ name: file.name, content, size: file.size }))
        .catch((error) => reject(error instanceof Error ? error : new Error(String(error))));
    };
    input.addEventListener("change", () => finish(input.files?.[0] ?? null), { once: true });
    input.addEventListener("cancel", () => finish(null), { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

export async function saveAccountsFile(
  defaultName: string,
  content: string,
): Promise<SavedAccountsFile | null> {
  const invoke = tauriInvoke();
  if (invoke) {
    return (await invoke("save_accounts_file", {
      defaultName,
      content,
    })) as SavedAccountsFile | null;
  }

  const blob = new Blob([content], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = defaultName;
  link.style.position = "fixed";
  link.style.left = "-9999px";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoke after the browser has started the download.
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  return { name: defaultName, path: "", size: blob.size };
}
