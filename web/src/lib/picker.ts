import { isTauri } from "../api.ts";

/**
 * Formats an avatar may use. The list is mirrored in the Rust picker
 * (`src-tauri/src/lib.rs`) so the native panel and the web layer agree: any
 * other image format, and any non-image file, is rejected.
 */
export const IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/tiff",
] as const;

export const IMAGE_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "tif",
  "tiff",
] as const;

/** Value for an `<input type="file">` fallback used outside the desktop shell. */
export const IMAGE_ACCEPT = [
  ...IMAGE_MIME_TYPES,
  ...IMAGE_EXTENSIONS.map((extension) => `.${extension}`),
].join(",");

const UNSUPPORTED_MESSAGE = "只支持 PNG、JPEG、GIF、WebP、BMP 或 TIFF 图片";

interface NativePickedImage {
  name: string;
  mime: string;
  dataUrl: string;
  size: number;
}

interface TauriInternals {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

function tauriInvoke(): TauriInternals["invoke"] | null {
  if (!isTauri()) return null;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals })
    .__TAURI_INTERNALS__;
  return typeof internals?.invoke === "function" ? internals.invoke.bind(internals) : null;
}

function decodeDataUrl(file: NativePickedImage): File {
  const comma = file.dataUrl.indexOf(",");
  if (comma < 0) throw new Error("文件内容无效，请重新选择");
  const header = file.dataUrl.slice(0, comma);
  const mime = /^data:([^;]+)/.exec(header)?.[1]?.toLowerCase() || file.mime.toLowerCase();
  const binary = atob(file.dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new File([bytes], file.name, { type: mime });
}

/**
 * Ask the user for an image. Inside the desktop shell this is the real macOS
 * open panel, filtered to common image formats; in a plain browser it falls
 * back to a hidden file input with the same accept list.
 */
export async function pickImageFile(): Promise<File | null> {
  const invoke = tauriInvoke();
  if (invoke) {
    const picked = (await invoke("pick_image")) as NativePickedImage | null;
    if (!picked) return null;
    const mime = picked.mime?.toLowerCase() ?? "";
    if (!(IMAGE_MIME_TYPES as readonly string[]).includes(mime)) {
      throw new Error(UNSUPPORTED_MESSAGE);
    }
    return decodeDataUrl(picked);
  }

  return new Promise<File | null>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = IMAGE_ACCEPT;
    input.style.position = "fixed";
    input.style.left = "-9999px";
    let settled = false;
    const finish = (file: File | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(file);
    };
    input.addEventListener("change", () => finish(input.files?.[0] ?? null), { once: true });
    input.addEventListener("cancel", () => finish(null), { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

/** Whether a picked file is one of the supported avatar image formats. */
export function isSupportedImageFile(file: File): boolean {
  const mime = file.type.trim().toLowerCase();
  if ((IMAGE_MIME_TYPES as readonly string[]).includes(mime)) return true;
  const extension = file.name.split(".").pop()?.trim().toLowerCase() ?? "";
  return (IMAGE_EXTENSIONS as readonly string[]).includes(extension);
}

export const unsupportedImageMessage = UNSUPPORTED_MESSAGE;