import { describe, expect, test } from "bun:test";
import { DOMParser } from "linkedom";
import {
  clampPan,
  clampZoom,
  controlHandlesSpace,
  DOUBLE_CLICK_MAX_ZOOM,
  DOUBLE_CLICK_MIN_ZOOM,
  fittedSize,
  imageFileName,
  isImageHref,
  maxPanOffset,
  MIN_ZOOM,
  nextDoubleClickZoom,
  stepIndex,
  zoomedAround,
} from "../web/src/lib/lightbox.ts";

describe("fitting a picture into the window", () => {
  test("keeps a 24 px margin and never enlarges a small picture", () => {
    expect(fittedSize({ width: 1200, height: 800 }, { width: 1000, height: 800 })).toEqual({
      width: 952,
      height: 635,
    });
    expect(fittedSize({ width: 100, height: 50 }, { width: 1000, height: 800 })).toEqual({
      width: 100,
      height: 50,
    });
  });

  test("rounds the fitted size so edges stay on whole pixels", () => {
    const fitted = fittedSize({ width: 1000, height: 333 }, { width: 600, height: 600 });
    expect(Number.isInteger(fitted.width)).toBe(true);
    expect(Number.isInteger(fitted.height)).toBe(true);
  });

  test("a window smaller than the margin still yields a drawable size", () => {
    expect(fittedSize({ width: 100, height: 50 }, { width: 40, height: 40 })).toEqual({
      width: 1,
      height: 1,
    });
    expect(fittedSize({ width: 0, height: 0 }, { width: 800, height: 600 })).toEqual({
      width: 0,
      height: 0,
    });
  });
});

describe("panning", () => {
  const fitted = { width: 200, height: 200 };
  const viewport = { width: 200, height: 200 };

  test("a picture at fit zoom cannot move", () => {
    expect(maxPanOffset(fitted, 1, viewport)).toEqual({ x: 0, y: 0 });
    expect(clampPan({ x: 50, y: -50 }, fitted, 1, viewport)).toEqual({ x: 0, y: 0 });
  });

  test("zoomed in, each axis stops when the edge reaches the window", () => {
    expect(maxPanOffset(fitted, 2, viewport)).toEqual({ x: 100, y: 100 });
    expect(clampPan({ x: 500, y: -500 }, fitted, 2, viewport)).toEqual({ x: 100, y: -100 });
    expect(clampPan({ x: 40, y: -20 }, fitted, 2, viewport)).toEqual({ x: 40, y: -20 });
  });

  test("panning is proportional to what sticks out, per axis", () => {
    expect(maxPanOffset({ width: 400, height: 160 }, 1.5, { width: 200, height: 200 })).toEqual({
      x: 200,
      y: 20,
    });
  });
});

describe("zoom limits", () => {
  test("clamps a pinch to 1×–5×", () => {
    expect(clampZoom(0.2)).toBe(MIN_ZOOM);
    expect(clampZoom(8)).toBe(5);
    expect(clampZoom(Number.NaN)).toBe(MIN_ZOOM);
    expect(clampZoom(2.5)).toBe(2.5);
  });

  test("a double-click zooms to the picture's own size, within 2×–4×", () => {
    const fitted = { width: 600, height: 400 };
    // 2400 device pixels on a 2× screen are 1200 points: twice the fitted size.
    expect(nextDoubleClickZoom(1, { width: 2400, height: 1600 }, fitted, 2)).toBe(
      DOUBLE_CLICK_MIN_ZOOM,
    );
    expect(nextDoubleClickZoom(1, { width: 1200, height: 800 }, fitted, 2)).toBe(2);
    expect(nextDoubleClickZoom(1, { width: 6000, height: 4000 }, fitted, 2)).toBe(
      DOUBLE_CLICK_MAX_ZOOM,
    );
  });

  test("a double-click while already zoomed returns to fit", () => {
    expect(nextDoubleClickZoom(1.5, { width: 1200, height: 800 }, { width: 600, height: 400 }, 2)).toBe(
      MIN_ZOOM,
    );
  });

  test("zooming keeps the pointer over the same part of the picture", () => {
    const fitted = { width: 200, height: 200 };
    const viewport = { width: 200, height: 200 };
    const leftOfCentre = { x: 50, y: 100 };
    const zoomed = zoomedAround(1, { x: 0, y: 0 }, leftOfCentre, 2, viewport, fitted);
    expect(zoomed.zoom).toBe(2);
    // The point 50 px left of the centre stays there: the picture moved right.
    expect(zoomed.pan).toEqual({ x: 50, y: 0 });
  });

  test("zooming out clamps the pan back to zero", () => {
    const fitted = { width: 200, height: 200 };
    const viewport = { width: 200, height: 200 };
    const zoomed = zoomedAround(2, { x: 80, y: -80 }, { x: 100, y: 100 }, 1, viewport, fitted);
    expect(zoomed.zoom).toBe(1);
    expect(zoomed.pan).toEqual({ x: 0, y: 0 });
  });
});

describe("moving through the gallery", () => {
  test("steps one picture without wrapping around", () => {
    expect(stepIndex(0, 1, 3)).toBe(1);
    expect(stepIndex(1, -1, 3)).toBe(0);
    expect(stepIndex(2, 1, 3)).toBe(2);
    expect(stepIndex(0, -1, 3)).toBe(0);
    expect(stepIndex(0, 1, 1)).toBe(0);
  });
});

describe("who owns the Space key", () => {
  test("a focused control keeps Space for its own activation", () => {
    const doc = new DOMParser().parseFromString(
      '<button id="button"></button><a id="link" href="https://example.com"></a><div id="plain"></div>',
      "text/html",
    );
    expect(controlHandlesSpace(doc.getElementById("button"))).toBe(true);
    expect(controlHandlesSpace(doc.getElementById("link"))).toBe(true);
    expect(controlHandlesSpace(doc.getElementById("plain"))).toBe(false);
    expect(controlHandlesSpace(null)).toBe(false);
  });
});

describe("recognising a link to a picture", () => {
  test("an image extension counts", () => {
    expect(isImageHref("https://example.com/photo.JPG")).toBe(true);
    expect(isImageHref("//cdn.example.com/a.webp")).toBe(true);
    expect(isImageHref("https://example.com/a.png?w=800")).toBe(true);
  });

  test("known image hosts and format queries count", () => {
    expect(isImageHref("https://substackcdn.com/image/fetch/w_800/https://x/a.jpg")).toBe(true);
    expect(isImageHref("https://images.unsplash.com/photo-1")).toBe(true);
    expect(isImageHref("https://pbs.twimg.com/media/ABC")).toBe(true);
    expect(isImageHref("https://example.com/asset?format=avif")).toBe(true);
  });

  test("article links and non-http schemes do not count", () => {
    expect(isImageHref("https://example.com/blog/post")).toBe(false);
    expect(isImageHref("https://example.com/a.png.html")).toBe(false);
    expect(isImageHref("mailto:someone@example.com")).toBe(false);
    expect(isImageHref("javascript:alert(1)")).toBe(false);
    expect(isImageHref("/a.png")).toBe(false);
    expect(isImageHref("")).toBe(false);
  });
});

describe("naming a saved picture", () => {
  test("prefers the attachment's own name", () => {
    expect(imageFileName("/api/attachments/7?inline=1", "holiday.png")).toBe("holiday.png");
  });

  test("uses the original URL behind the local proxy", () => {
    expect(
      imageFileName("/api/image?url=https%3A%2F%2Fexample.com%2Fimg%2Fsunset.jpg", null),
    ).toBe("sunset.jpg");
  });

  test("adds an extension when the name has none", () => {
    expect(imageFileName("https://example.com/photo", null, "jpg")).toBe("photo.jpg");
  });

  test("falls back to a generic name for data images", () => {
    expect(imageFileName("data:image/png;base64,AAAA", null)).toBe("image.png");
  });
});
