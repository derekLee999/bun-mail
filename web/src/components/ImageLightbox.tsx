// The in-window picture viewer.
//
// Everything is already on screen when the viewer opens: the clicked picture
// keeps its URL, so the browser serves it from the decoded cache and there is
// no flash of an empty frame. The overlay covers the whole window, the picture
// is fitted with a 24 px margin, and the rest is gestures: double-click,
// pinch, two-finger pan once zoomed, a horizontal swipe to move through the
// message's other pictures, and the keyboard.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useModalFocus } from "../lib/modal-focus.ts";
import {
  clampPan,
  clampZoom,
  controlHandlesSpace,
  DOUBLE_CLICK_RESET,
  fittedSize,
  imageFileName,
  MAX_ZOOM,
  MIN_ZOOM,
  nextDoubleClickZoom,
  PAN_MIN_ZOOM,
  stepIndex,
  SWIPE_DISTANCE,
  ZOOM_STEP,
  zoomedAround,
  type Point,
  type Size,
} from "../lib/lightbox.ts";
import type { LightboxItem } from "../lib/image-gallery.ts";
import { ChevronIcon, CloseIcon, CopyIcon, SaveIcon } from "./Icons.tsx";

/** How long a quiet moment has to be before a new swipe may start. */
const SWIPE_IDLE_MS = 160;
const CLOSING_MS = 180;
const ANIMATION_MS = 200;
/** Pointer travel below this is a click, above it a drag. */
const DRAG_LIMIT = 4;
/** Largest side copied or drawn to a canvas; bigger pictures are scaled down. */
const MAX_CANVAS_SIDE = 8192;

interface ImageLightboxProps {
  items: LightboxItem[];
  initialIndex: number;
  onClose: () => void;
}

interface GestureEvent extends Event {
  scale?: number;
  clientX?: number;
  clientY?: number;
}

function viewportSize(): Size {
  return { width: window.innerWidth, height: window.innerHeight };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function extensionForMime(mime: string): string {
  const known: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/heic": "heic",
    "image/avif": "avif",
    "image/tiff": "tiff",
    "image/svg+xml": "svg",
    "image/bmp": "bmp",
  };
  return known[mime.toLowerCase()] ?? "png";
}

async function fetchBlob(src: string): Promise<Blob> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.blob();
}

function decodeImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("decode failed"));
    image.src = src;
  });
}

/** Clipboard entries are PNG, so anything else is redrawn onto a canvas. */
async function toPngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = await decodeImage(objectUrl);
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height) throw new Error("empty image");
    const scale = Math.min(1, MAX_CANVAS_SIDE / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no canvas");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (!png) throw new Error("no png");
    return png;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export default function ImageLightbox({
  items,
  initialIndex,
  onClose,
}: ImageLightboxProps) {
  const { t } = useTranslation();
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  useModalFocus(overlayRef);

  const [index, setIndex] = useState(() =>
    Math.min(Math.max(0, initialIndex), Math.max(0, items.length - 1)),
  );
  const [zoom, setZoom] = useState(MIN_ZOOM);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [fitted, setFitted] = useState<Size | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [fallback, setFallback] = useState(false);
  const [entered, setEntered] = useState(false);
  const [closing, setClosing] = useState(false);
  const [animated, setAnimated] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);

  const item = items[index];
  const source = item ? (fallback ? item.src : (item.largeSrc ?? item.src)) : "";
  const zoomed = zoom > PAN_MIN_ZOOM;

  // Gesture and pointer handlers are installed once and read these refs, so
  // they always see the current picture and transform without re-binding.
  const stateRef = useRef({ zoom, pan, fitted, index, status });
  stateRef.current = { zoom, pan, fitted, index, status };
  const closingRef = useRef(false);
  const closeTimer = useRef<number | null>(null);
  const animateTimer = useRef<number | null>(null);
  const swipe = useRef({ distance: 0, consumed: false, timer: 0 });
  const gestureStart = useRef(0);
  const press = useRef<{ x: number; y: number; onImage: boolean } | null>(null);
  const drag = useRef<{
    startPan: Point;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);

  const applyView = useCallback((next: { zoom: number; pan: Point }, animate: boolean) => {
    setZoom(next.zoom);
    setPan(next.pan);
    if (animate) {
      setAnimated(true);
      if (animateTimer.current !== null) window.clearTimeout(animateTimer.current);
      animateTimer.current = window.setTimeout(() => setAnimated(false), ANIMATION_MS);
    } else {
      setAnimated(false);
    }
  }, []);

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (prefersReducedMotion()) {
      onClose();
      return;
    }
    setClosing(true);
    closeTimer.current = window.setTimeout(onClose, CLOSING_MS);
  }, [onClose]);

  useEffect(() => {
    return () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      if (animateTimer.current !== null) window.clearTimeout(animateTimer.current);
      if (swipe.current.timer) window.clearTimeout(swipe.current.timer);
    };
  }, []);

  // A drag that loses the window (released outside, switched app) must not
  // resume when the pointer comes back without a button held.
  useEffect(() => {
    const onBlur = () => {
      press.current = null;
      drag.current = null;
    };
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // The open animation starts from a slightly smaller picture once the real
  // size is known, so it lands on the final frame instead of jumping.
  useEffect(() => {
    if (status !== "ready" || entered) return;
    if (prefersReducedMotion()) {
      setEntered(true);
      return;
    }
    const frame = window.requestAnimationFrame(() => setEntered(true));
    return () => window.cancelAnimationFrame(frame);
  }, [status, entered]);

  // The clicked picture is usually still cached by the document, but its load
  // event can already have fired before React attached the handler.
  useLayoutEffect(() => {
    const image = imageRef.current;
    if (!image || status !== "loading" || !image.complete || !image.naturalWidth) return;
    const natural = { width: image.naturalWidth, height: image.naturalHeight };
    setFitted(fittedSize(natural, viewportSize()));
    setZoom(MIN_ZOOM);
    setPan({ x: 0, y: 0 });
    setStatus("ready");
  }, [status, source]);

  const handleLoad = useCallback(() => {
    const image = imageRef.current;
    if (!image || !image.naturalWidth || !image.naturalHeight) return;
    setFitted(fittedSize({ width: image.naturalWidth, height: image.naturalHeight }, viewportSize()));
    setZoom(MIN_ZOOM);
    setPan({ x: 0, y: 0 });
    setStatus("ready");
  }, []);

  const handleError = useCallback(() => {
    const current = items[index];
    if (current?.largeSrc && !fallback) {
      // An image link that fails to load still has the picture on screen.
      setFallback(true);
      setStatus("loading");
      return;
    }
    setStatus("error");
  }, [items, index, fallback]);

  const goTo = useCallback(
    (next: number) => {
      if (next === stateRef.current.index || next < 0 || next >= items.length) return;
      setIndex(next);
      setFallback(false);
      setFitted(null);
      setZoom(MIN_ZOOM);
      setPan({ x: 0, y: 0 });
      setStatus("loading");
    },
    [items.length],
  );

  const step = useCallback(
    (delta: number) => {
      const current = stateRef.current;
      const next = stepIndex(current.index, delta, items.length);
      if (next !== current.index) goTo(next);
    },
    [items.length, goTo],
  );

  // Neighbouring pictures are fetched while the current one is looked at, so
  // stepping usually lands on a decoded frame.
  useEffect(() => {
    const preloaders: HTMLImageElement[] = [];
    for (const offset of [-1, 1]) {
      const neighbor = items[index + offset];
      if (!neighbor) continue;
      const image = new Image();
      image.src = neighbor.largeSrc ?? neighbor.src;
      preloaders.push(image);
    }
    return () => {
      for (const image of preloaders) image.src = "";
    };
  }, [index, items]);

  useEffect(() => {
    const onResize = () => {
      const image = imageRef.current;
      const current = stateRef.current;
      if (!image || !current.fitted || !image.naturalWidth) return;
      const next = fittedSize(
        { width: image.naturalWidth, height: image.naturalHeight },
        viewportSize(),
      );
      setFitted(next);
      setPan(clampPan(current.pan, next, current.zoom, viewportSize()));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const zoomAtPoint = useCallback(
    (point: Point, target: number, animate: boolean) => {
      const current = stateRef.current;
      if (!current.fitted) return;
      if (target <= MIN_ZOOM) {
        applyView({ zoom: MIN_ZOOM, pan: { x: 0, y: 0 } }, animate);
        return;
      }
      applyView(
        zoomedAround(current.zoom, current.pan, point, target, viewportSize(), current.fitted),
        animate,
      );
    },
    [applyView],
  );

  const onDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as Element | null;
    if (!target?.closest(".lightbox-image")) return;
    const image = imageRef.current;
    const current = stateRef.current;
    if (!image || !current.fitted) return;
    event.preventDefault();
    event.stopPropagation();
    const next =
      current.zoom > DOUBLE_CLICK_RESET
        ? MIN_ZOOM
        : nextDoubleClickZoom(
            current.zoom,
            { width: image.naturalWidth, height: image.naturalHeight },
            current.fitted,
            window.devicePixelRatio || 1,
          );
    zoomAtPoint({ x: event.clientX, y: event.clientY }, next, true);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as Element | null;
    if (target?.closest(".lightbox-ui")) return;
    const onImage = Boolean(target?.closest(".lightbox-image"));
    press.current = { x: event.clientX, y: event.clientY, onImage };
    // At fit zoom there is nothing to drag; the press is only there to close
    // on a click away from the picture. Dragging starts once the picture is
    // larger than the window.
    if (stateRef.current.zoom <= PAN_MIN_ZOOM) return;
    drag.current = {
      startPan: stateRef.current.pan,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current) return;
    // A missed pointerup (released outside the window, lost focus) must not
    // leave the picture following the pointer with no button held.
    if (event.pointerType !== "touch" && event.buttons === 0) {
      drag.current = null;
      press.current = null;
      return;
    }
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    if (!current.moved && Math.hypot(dx, dy) > DRAG_LIMIT) current.moved = true;
    const fittedNow = stateRef.current.fitted;
    if (!fittedNow) return;
    applyView(
      {
        zoom: stateRef.current.zoom,
        pan: clampPan(
          { x: current.startPan.x + dx, y: current.startPan.y + dy },
          fittedNow,
          stateRef.current.zoom,
          viewportSize(),
        ),
      },
      false,
    );
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const started = press.current;
    const dragged = drag.current;
    press.current = null;
    drag.current = null;
    if (!started) return;
    const moved =
      dragged?.moved ||
      Math.hypot(event.clientX - started.x, event.clientY - started.y) > DRAG_LIMIT;
    if (moved) return;
    // A click away from the picture closes, like every other picture viewer.
    if (!started.onImage) requestClose();
  };

  // Wheel, pinch and keyboard are attached once and forwarded to the latest
  // render, so their closures always see the current picture.
  const wheelHandler = useRef<(event: WheelEvent) => void>(() => {});
  wheelHandler.current = (event: WheelEvent) => {
    event.preventDefault();
    const current = stateRef.current;
    if (event.ctrlKey || event.metaKey) {
      if (!current.fitted) return;
      const factor = Math.exp(-event.deltaY * 0.01);
      applyView(
        zoomedAround(
          current.zoom,
          current.pan,
          { x: event.clientX, y: event.clientY },
          current.zoom * factor,
          viewportSize(),
          current.fitted,
        ),
        false,
      );
      return;
    }
    if (current.zoom > PAN_MIN_ZOOM) {
      if (!current.fitted) return;
      applyView(
        {
          zoom: current.zoom,
          pan: clampPan(
            { x: current.pan.x + event.deltaX, y: current.pan.y - event.deltaY },
            current.fitted,
            current.zoom,
            viewportSize(),
          ),
        },
        false,
      );
      return;
    }
    // At fit zoom only a horizontal swipe changes the picture. A gesture
    // switches once and then rests until the trackpad goes quiet, so one
    // long swipe cannot run through the whole gallery.
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    const state = swipe.current;
    if (state.consumed) return;
    state.distance += event.deltaX;
    if (Math.abs(state.distance) >= SWIPE_DISTANCE) {
      const delta = state.distance > 0 ? 1 : -1;
      state.distance = 0;
      state.consumed = true;
      step(delta);
    }
    if (state.timer) window.clearTimeout(state.timer);
    state.timer = window.setTimeout(() => {
      swipe.current.distance = 0;
      swipe.current.consumed = false;
      swipe.current.timer = 0;
    }, SWIPE_IDLE_MS);
  };

  const gestureHandler = useRef<(event: GestureEvent) => void>(() => {});
  gestureHandler.current = (event: GestureEvent) => {
    event.preventDefault();
    const current = stateRef.current;
    if (!current.fitted) return;
    const point = {
      x: event.clientX || window.innerWidth / 2,
      y: event.clientY || window.innerHeight / 2,
    };
    if (event.type === "gesturestart") {
      gestureStart.current = current.zoom;
      return;
    }
    if (event.type === "gesturechange") {
      const nextZoom = clampZoom(gestureStart.current * (event.scale || 1));
      applyView(
        zoomedAround(current.zoom, current.pan, point, nextZoom, viewportSize(), current.fitted),
        false,
      );
      return;
    }
    gestureStart.current = 0;
  };

  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const onWheel = (event: WheelEvent) => wheelHandler.current(event);
    const onGesture = (event: Event) => gestureHandler.current(event as GestureEvent);
    overlay.addEventListener("wheel", onWheel, { passive: false });
    overlay.addEventListener("gesturestart", onGesture, { passive: false });
    overlay.addEventListener("gesturechange", onGesture, { passive: false });
    overlay.addEventListener("gestureend", onGesture, { passive: false });
    return () => {
      overlay.removeEventListener("wheel", onWheel);
      overlay.removeEventListener("gesturestart", onGesture);
      overlay.removeEventListener("gesturechange", onGesture);
      overlay.removeEventListener("gestureend", onGesture);
    };
  }, []);

  const copyCurrent = useCallback(async () => {
    const current = items[stateRef.current.index];
    if (!current || busyRef.current) return;
    const src = fallback ? current.src : (current.largeSrc ?? current.src);
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const blob = await fetchBlob(src);
      const png = await toPngBlob(blob);
      if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      setNotice(t("reader.lightbox.copied"));
    } catch {
      setNotice(t("reader.lightbox.copyFailed"));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [items, fallback, t]);

  const saveCurrent = useCallback(async () => {
    const current = items[stateRef.current.index];
    if (!current || busyRef.current) return;
    const src = fallback ? current.src : (current.largeSrc ?? current.src);
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const blob = await fetchBlob(src);
      const name = imageFileName(src, current.filename, extensionForMime(blob.type));
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = name;
      anchor.rel = "noopener";
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
    } catch {
      setNotice(t("reader.lightbox.saveFailed"));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [items, fallback, t]);

  const keyHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  keyHandler.current = (event: KeyboardEvent) => {
    const key = event.key;
    const meta = event.metaKey || event.ctrlKey;
    const current = stateRef.current;

    if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      requestClose();
      return;
    }
    if (key === " " || key === "Spacebar") {
      // Leave Space to a focused button/link so it activates it; elsewhere
      // Space still closes the viewer.
      if (controlHandlesSpace(event.target as Element | null)) return;
      event.preventDefault();
      event.stopPropagation();
      requestClose();
      return;
    }
    if (!meta && key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      step(-1);
      return;
    }
    if (!meta && key === "ArrowRight") {
      event.preventDefault();
      event.stopPropagation();
      step(1);
      return;
    }
    if ((meta && (key === "c" || key === "C")) || (meta && (key === "s" || key === "S"))) {
      event.preventDefault();
      event.stopPropagation();
      if (key.toLowerCase() === "c") void copyCurrent();
      else void saveCurrent();
      return;
    }
    if (key === "=" || key === "+" || key === "-" || key === "0") {
      event.preventDefault();
      event.stopPropagation();
      const fittedNow = current.fitted;
      if (!fittedNow) return;
      const centre = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
      if (key === "0") {
        applyView({ zoom: MIN_ZOOM, pan: { x: 0, y: 0 } }, true);
        return;
      }
      const factor = key === "-" ? 1 / ZOOM_STEP : ZOOM_STEP;
      applyView(
        zoomedAround(
          current.zoom,
          current.pan,
          centre,
          Math.min(MAX_ZOOM, current.zoom * factor),
          viewportSize(),
          fittedNow,
        ),
        true,
      );
      return;
    }
    // The app's single-key shortcuts (j/k to change thread, t to translate,
    // w to write, "/" to search) must not fire behind the viewer.
    if (!meta && ["j", "k", "t", "w", "/"].includes(key)) {
      event.stopPropagation();
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keyHandler.current(event);
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  if (!item) return null;

  const anchorStyle: CSSProperties = {
    width: fitted?.width ?? 0,
    height: fitted?.height ?? 0,
    transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px)) scale(${zoom})`,
  };
  const rootClass = [
    "lightbox",
    entered ? "is-entered" : "",
    closing ? "is-closing" : "",
    zoomed ? "is-zoomed" : "",
    animated ? "is-animated" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return createPortal(
    <div
      ref={overlayRef}
      className={rootClass}
      role="dialog"
      aria-modal="true"
      aria-label={t("reader.lightbox.title")}
      tabIndex={-1}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        press.current = null;
        drag.current = null;
      }}
      onDoubleClick={onDoubleClick}
    >
      <div className="lightbox-backdrop" aria-hidden="true" />

      <div className="lightbox-anchor" style={anchorStyle}>
        <div className="lightbox-picture">
          <img
            ref={imageRef}
            className="lightbox-image"
            src={source}
            alt={item.alt}
            draggable={false}
            onLoad={handleLoad}
            onError={handleError}
            onDragStart={(event) => event.preventDefault()}
          />
        </div>
      </div>

      {status === "loading" ? (
        <div className="lightbox-loading" aria-hidden="true">
          <span className="spinner" />
        </div>
      ) : null}
      {status === "error" ? (
        <div className="lightbox-error" role="alert">
          <p>{t("reader.lightbox.loadFailed")}</p>
          <button type="button" className="lightbox-ui secondary" onClick={requestClose}>
            {t("reader.lightbox.close")}
          </button>
        </div>
      ) : null}

      {items.length > 1 && status !== "error" ? (
        <>
          <button
            type="button"
            className="lightbox-ui lightbox-nav is-previous"
            title={t("reader.lightbox.previous")}
            aria-label={t("reader.lightbox.previous")}
            disabled={index === 0}
            onClick={() => step(-1)}
          >
            <ChevronIcon size={20} />
          </button>
          <button
            type="button"
            className="lightbox-ui lightbox-nav is-next"
            title={t("reader.lightbox.next")}
            aria-label={t("reader.lightbox.next")}
            disabled={index === items.length - 1}
            onClick={() => step(1)}
          >
            <ChevronIcon size={20} />
          </button>
          <span className="lightbox-ui lightbox-counter" aria-live="polite">
            {t("reader.lightbox.counter", {
              current: index + 1,
              total: items.length,
            })}
          </span>
        </>
      ) : null}

      <div
        className="lightbox-ui lightbox-toolbar"
        role="toolbar"
        aria-label={t("reader.lightbox.actions")}
      >
        <button
          type="button"
          className="lightbox-button"
          title={t("reader.lightbox.copy")}
          aria-label={t("reader.lightbox.copy")}
          disabled={busy || status !== "ready"}
          onClick={() => void copyCurrent()}
        >
          <CopyIcon size={15} />
          <span>{t("reader.lightbox.copy")}</span>
        </button>
        <button
          type="button"
          className="lightbox-button"
          title={t("reader.lightbox.save")}
          aria-label={t("reader.lightbox.save")}
          disabled={busy || status !== "ready"}
          onClick={() => void saveCurrent()}
        >
          <SaveIcon size={15} />
          <span>{t("reader.lightbox.save")}</span>
        </button>
        <span className="lightbox-separator" aria-hidden="true" />
        <button
          type="button"
          className="lightbox-button is-icon"
          title={t("reader.lightbox.close")}
          aria-label={t("reader.lightbox.close")}
          onClick={requestClose}
        >
          <CloseIcon size={15} />
        </button>
      </div>

      <div className="lightbox-ui lightbox-notice" role="status" aria-live="polite">
        {notice}
      </div>
    </div>,
    document.body,
  );
}
