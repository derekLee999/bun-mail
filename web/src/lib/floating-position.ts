/** The caret line a floating element hangs from, in viewport coordinates. */
export interface AnchorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface BoxSize {
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export type FloatingPlacement = "above" | "below";

export interface FloatingPosition {
  left: number;
  top: number;
  placement: FloatingPlacement;
}

export interface InsightPosition extends FloatingPosition {
  /** The room on the chosen side; the card scrolls instead of crossing the selection. */
  maxHeight: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * Places a floating box near a selection: above it when that side has room,
 * otherwise below, and always fully inside the window. The box is centered
 * on the caret line but stops at the window edges instead of being cut off.
 */
export function placeFloatingBox(
  anchor: AnchorRect,
  box: BoxSize,
  viewport: ViewportSize,
  gap = 10,
  margin = 10,
): FloatingPosition {
  const spaceAbove = anchor.top - gap - margin;
  const spaceBelow = viewport.height - anchor.bottom - gap - margin;
  const placement: FloatingPlacement =
    spaceAbove >= box.height
      ? "above"
      : spaceBelow >= box.height
        ? "below"
        : spaceAbove >= spaceBelow
          ? "above"
          : "below";

  const rawTop =
    placement === "above"
      ? anchor.top - gap - box.height
      : anchor.bottom + gap;
  const top = clamp(rawTop, margin, viewport.height - margin - box.height);
  const center = (anchor.left + anchor.right) / 2;
  const left = clamp(center - box.width / 2, margin, viewport.width - margin - box.width);

  return { left, top, placement };
}

/** A card under 140px would be too cramped to be worth opening on that side. */
const MIN_PANEL_SIDE = 140;
/** The reader's card never grows beyond this, even on a tall window. */
export const INSIGHT_MAX_HEIGHT = 560;

/**
 * Places the explanation card on the side with more room. The decision uses
 * the space around the selection, not the card's current height, so the card
 * does not jump from above to below when the answer replaces the skeleton.
 * Its max height is the room on that side, which keeps a long answer from
 * covering the selected sentence.
 */
export function placeInsightPanel(
  anchor: AnchorRect,
  box: BoxSize,
  viewport: ViewportSize,
  gap = 12,
  margin = 12,
): InsightPosition {
  const spaceAbove = Math.max(0, anchor.top - gap - margin);
  const spaceBelow = Math.max(0, viewport.height - anchor.bottom - gap - margin);

  let placement: FloatingPlacement;
  if (spaceBelow >= MIN_PANEL_SIDE && spaceBelow >= spaceAbove) {
    placement = "below";
  } else if (spaceAbove >= MIN_PANEL_SIDE) {
    placement = "above";
  } else {
    placement = spaceBelow >= spaceAbove ? "below" : "above";
  }

  const top =
    placement === "below"
      ? Math.max(margin, anchor.bottom + gap)
      : Math.max(margin, anchor.top - gap - box.height);
  const center = (anchor.left + anchor.right) / 2;
  const left = clamp(center - box.width / 2, margin, viewport.width - margin - box.width);
  const maxHeight = Math.max(
    120,
    Math.min(
      INSIGHT_MAX_HEIGHT,
      placement === "below"
        ? viewport.height - top - margin
        : anchor.top - gap - margin,
    ),
  );

  return { left, top, placement, maxHeight };
}
