// Pure rules for the in-window image viewer: how a picture is fitted into the
// window, how far it may be dragged and zoomed, how a double-click picks its
// zoom, and which links point straight at an image. Kept apart from the
// component so the numbers can be tested without a browser.

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Room kept between the picture and the window edge at fit zoom. */
export const FIT_PADDING = 24;
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 5;
/** `=` and `-` change the zoom by this factor; a pinch uses the same range. */
export const ZOOM_STEP = 1.35;
/** A double-click aims between these, close to the picture's own size. */
export const DOUBLE_CLICK_MIN_ZOOM = 2;
export const DOUBLE_CLICK_MAX_ZOOM = 4;
/** Above this, the next double-click returns to fit instead of zooming in. */
export const DOUBLE_CLICK_RESET = 1.2;
/** Below this the picture already fits, so dragging would have nothing to do. */
export const PAN_MIN_ZOOM = 1.01;
/** Horizontal trackpad travel that counts as one swipe. */
export const SWIPE_DISTANCE = 60;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * The size a picture takes at fit zoom: as large as the window allows while
 * keeping `padding` on every side, never larger than the picture itself, and
 * rounded so the edges do not land on half pixels while dragging.
 */
export function fittedSize(natural: Size, viewport: Size, padding = FIT_PADDING): Size {
  if (natural.width <= 0 || natural.height <= 0) return { width: 0, height: 0 };
  const boxWidth = Math.max(1, viewport.width - padding * 2);
  const boxHeight = Math.max(1, viewport.height - padding * 2);
  const scale = Math.min(1, boxWidth / natural.width, boxHeight / natural.height);
  return {
    width: Math.max(1, Math.round(natural.width * scale)),
    height: Math.max(1, Math.round(natural.height * scale)),
  };
}

/**
 * The largest drag on each axis: half of what sticks out of the window once
 * the fitted picture is zoomed. Zero while the picture still fits, which is
 * why a picture at fit zoom cannot be moved at all.
 */
export function maxPanOffset(fitted: Size, zoom: number, viewport: Size): Point {
  return {
    x: Math.max(0, (fitted.width * zoom - viewport.width) / 2),
    y: Math.max(0, (fitted.height * zoom - viewport.height) / 2),
  };
}

export function clampPan(pan: Point, fitted: Size, zoom: number, viewport: Size): Point {
  const limit = maxPanOffset(fitted, zoom, viewport);
  // `clamp` can hand back -0 when it clamps a negative value to zero; a point
  // at rest is plain zero.
  const axis = (value: number, bound: number): number => {
    const clamped = clamp(value, -bound, bound);
    return clamped === 0 ? 0 : clamped;
  };
  return { x: axis(pan.x, limit.x), y: axis(pan.y, limit.y) };
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return MIN_ZOOM;
  return clamp(zoom, MIN_ZOOM, MAX_ZOOM);
}

/**
 * What a double-click zooms to. Coming from a zoom beyond `DOUBLE_CLICK_RESET`
 * it goes back to fit; otherwise it aims for the picture's own point size
 * (the pixel width divided by the screen scale) and stays between 2× and 4×,
 * so tiny pictures still get a useful magnified view.
 */
export function nextDoubleClickZoom(
  currentZoom: number,
  natural: Size,
  fitted: Size,
  pixelRatio: number,
): number {
  if (currentZoom > DOUBLE_CLICK_RESET) return MIN_ZOOM;
  const ratio = pixelRatio > 0 ? pixelRatio : 1;
  const base =
    fitted.width > 0 ? natural.width / ratio / fitted.width : DOUBLE_CLICK_MIN_ZOOM;
  return clamp(base, DOUBLE_CLICK_MIN_ZOOM, DOUBLE_CLICK_MAX_ZOOM);
}

/**
 * Changes the zoom while keeping the point under the pointer where it is:
 * the picture is recentred by the difference the zoom introduces, then kept
 * inside the window.
 */
export function zoomedAround(
  currentZoom: number,
  pan: Point,
  point: Point,
  nextZoom: number,
  viewport: Size,
  fitted: Size,
): { zoom: number; pan: Point } {
  const zoom = clampZoom(nextZoom);
  const ratio = zoom / (currentZoom || 1);
  const centre = { x: viewport.width / 2, y: viewport.height / 2 };
  const anchor = {
    x: point.x - centre.x - pan.x,
    y: point.y - centre.y - pan.y,
  };
  const moved = {
    x: pan.x - (ratio - 1) * anchor.x,
    y: pan.y - (ratio - 1) * anchor.y,
  };
  return { zoom, pan: clampPan(moved, fitted, zoom, viewport) };
}

/**
 * The next picture in the gallery. Moving past either end keeps the current
 * one: the viewer stops at the ends instead of wrapping around, so a fast
 * swipe cannot jump from the last picture to the first.
 */
export function stepIndex(index: number, delta: number, count: number): number {
  if (count <= 1) return index;
  const next = index + delta;
  if (next < 0 || next >= count) return index;
  return next;
}

const SPACE_CONTROL_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "[contenteditable]",
  '[role="button"]',
  '[role="link"]',
  '[role="menuitem"]',
].join(", ");

/**
 * Whether Space belongs to a focused control. In the viewer, Space closes the
 * overlay unless the focus is on something the browser activates with Space.
 */
export function controlHandlesSpace(
  target: { closest?: (selector: string) => unknown } | null,
): boolean {
  return Boolean(target?.closest?.(SPACE_CONTROL_SELECTOR));
}

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "heic",
  "avif",
  "tiff",
  "tif",
  "bmp",
]);

/** Hosts that serve an image from a URL without an image extension. */
const IMAGE_HOSTS: Array<{ host: string; path?: string; subdomains?: boolean }> = [
  { host: "substackcdn.com", path: "/image/fetch/", subdomains: true },
  { host: "substack-post-media.s3.amazonaws.com" },
  { host: "miro.medium.com" },
  { host: "media.beehiiv.com" },
  { host: "beehiiv-images-production.s3.amazonaws.com" },
  { host: "images.unsplash.com" },
  { host: "cdn.sanity.io", path: "/images/" },
  { host: "framerusercontent.com", path: "/images/" },
  { host: "pbs.twimg.com", path: "/media/" },
];

/**
 * Whether a link points at a picture rather than at a page. Only links that
 * carry an image extension, a known image host, or a `format=image`-style
 * query count: the reader opens every other link in the browser, as the mail
 * author intended.
 */
export function isImageHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const absolute = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
  let url: URL;
  try {
    url = new URL(absolute);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;

  const path = url.pathname.toLowerCase();
  const dot = path.lastIndexOf(".");
  if (dot >= 0 && IMAGE_EXTENSIONS.has(path.slice(dot + 1))) return true;

  const host = url.hostname.toLowerCase();
  for (const rule of IMAGE_HOSTS) {
    const matchesHost = rule.subdomains
      ? host === rule.host || host.endsWith(`.${rule.host}`)
      : host === rule.host;
    if (!matchesHost) continue;
    if (!rule.path || path.startsWith(rule.path)) return true;
  }

  const format = (url.searchParams.get("format") ?? "").toLowerCase();
  return IMAGE_EXTENSIONS.has(format);
}

/** The file name a saved picture should get. */
export function imageFileName(
  src: string,
  filename?: string | null,
  fallbackExtension = "png",
): string {
  const explicit = filename?.trim();
  if (explicit) return explicit;

  const name = basenameOf(src);
  if (!name) return `image.${fallbackExtension}`;
  return /\.[a-z0-9]{1,5}$/i.test(name) ? name : `${name}.${fallbackExtension}`;
}

/**
 * The last path segment of the picture URL. Remote images arrive through the
 * local proxy as `/api/image?url=…`, so the original URL is what names the
 * file; a data URL has no name at all.
 */
function basenameOf(src: string): string | null {
  if (src.startsWith("data:")) return null;
  try {
    const proxy = new URL(src, "http://localhost/");
    const inner = proxy.searchParams.get("url");
    const target = new URL(inner ?? proxy.pathname, proxy);
    const last = target.pathname.split("/").filter(Boolean).pop() ?? "";
    if (!last) return null;
    try {
      return decodeURIComponent(last);
    } catch {
      return last;
    }
  } catch {
    return null;
  }
}
