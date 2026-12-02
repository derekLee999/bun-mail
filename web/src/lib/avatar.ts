import { isSupportedImageFile, unsupportedImageMessage } from "./picker.ts";

const MAX_SOURCE_BYTES = 15 * 1024 * 1024;
const AVATAR_PIXELS = 192;

function loadImage(file: File): Promise<{ image: HTMLImageElement; url: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => resolve({ image, url });
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("无法读取这张图片，请换一张试试"));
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
    throw new Error(unsupportedImageMessage);
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error("头像图片不能超过 15 MB");
  }

  const { image, url } = await loadImage(file);
  try {
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height) throw new Error("无法读取这张图片，请换一张试试");

    const side = Math.min(width, height);
    const sourceX = (width - side) / 2;
    const sourceY = (height - side) / 2;

    const canvas = document.createElement("canvas");
    canvas.width = AVATAR_PIXELS;
    canvas.height = AVATAR_PIXELS;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("当前环境无法处理图片");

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