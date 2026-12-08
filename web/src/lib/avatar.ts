import i18next from "i18next";
import { isSupportedImageFile } from "./picker.ts";

const MAX_SOURCE_BYTES = 15 * 1024 * 1024;
const AVATAR_PIXELS = 192;

function loadImage(file: File): Promise<{ image: HTMLImageElement; url: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => resolve({ image, url });
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(i18next.t("accounts.avatar.unreadable")));
    };
    image.src = url;
  });
}

/**
 * Turn a user-picked photo into a small square data URL. Storing ~15 KB of
 * JPEG in SQLite is far cheaper than shipping the original file around on
 * every account refresh.
 */
export async function fileToAvatarDataUrl(file: File): Promise<string> {
  if (!isSupportedImageFile(file)) {
    throw new Error(i18next.t("accounts.avatar.unsupportedType"));
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error(i18next.t("accounts.avatar.tooLarge"));
  }

  const { image, url } = await loadImage(file);
  try {
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height) throw new Error(i18next.t("accounts.avatar.unreadable"));

    const side = Math.min(width, height);
    const sourceX = (width - side) / 2;
    const sourceY = (height - side) / 2;

    const canvas = document.createElement("canvas");
    canvas.width = AVATAR_PIXELS;
    canvas.height = AVATAR_PIXELS;
    const context = canvas.getContext("2d");
    if (!context) throw new Error(i18next.t("accounts.avatar.noCanvas"));

    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.fillStyle = "#f2f2f4";
    context.fillRect(0, 0, AVATAR_PIXELS, AVATAR_PIXELS);
    context.drawImage(
      image,
      sourceX,
      sourceY,
      side,
      side,
      0,
      0,
      AVATAR_PIXELS,
      AVATAR_PIXELS,
    );

    return canvas.toDataURL("image/jpeg", 0.87);
  } finally {
    URL.revokeObjectURL(url);
  }
}