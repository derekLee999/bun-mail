import { useEffect, useRef, type RefObject } from "react";

/**
 * Keyboard and screen-reader containment for modal dialogs.
 *
 * `aria-modal="true"` is only a promise to assistive technology that nothing
 * behind the dialog can be reached; nothing in the browser enforces it. Every
 * modal in the app therefore calls `useModalFocus` on its overlay, which keeps
 * that promise for as long as the dialog is open:
 *
 * - every sibling of the overlay goes `inert` (no Tab, no clicks, no
 *   screen-reader cursor), including ones React mounts while the dialog is up;
 * - Tab and Shift+Tab wrap inside the overlay instead of leaving the page;
 * - focus lands inside the dialog on open and returns to the control that
 *   opened it on close.
 *
 * A sibling marked `data-modal-passthrough` stays live. Two need it: the
 * window drag strip (Tauri starts a window drag from its mousedown, and
 * `inert` swallows pointer events) and the toast live region (a status message
 * raised behind a dialog still has to be announced).
 */

/** Sibling of an overlay that stays interactive while a dialog is open. */
const PASSTHROUGH = "data-modal-passthrough";

/** What the browser puts in the tab order, minus the disabled. */
const TAB_STOPS = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable]:not([contenteditable="false"])',
].join(",");

/** A dialog, or the element that wraps one. */
const DIALOG = '[role="dialog"], [role="alertdialog"]';

/** The tab stops inside `root`, in document order. */
export function focusableWithin(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TAB_STOPS)).filter((element) => {
    if (element.closest("[hidden], [inert]")) return false;
    // Only the checked radio of a group is a tab stop; the others are reached
    // with the arrow keys.
    if (element.tagName === "INPUT") {
      const input = element as HTMLInputElement;
      if (input.type === "radio" && !input.checked) return false;
    }
    return true;
  });
}

/**
 * Where a Tab from `from` has to go for focus to stay inside `overlay`, or
 * `null` when the browser's own order already does that.
 *
 * Focus on the last stop wraps to the first, on the first stop Shift+Tab wraps
 * to the last, and in between the natural move is left alone. From something
 * that is not a tab stop (the dialog itself, a `tabindex="-1"` element) the
 * nearest stop in document order is taken instead.
 */
export function nextTabStop(
  overlay: HTMLElement,
  from: Element,
  backwards: boolean,
): HTMLElement | null {
  const stops = focusableWithin(overlay);
  if (stops.length === 0) return null;
  const last = stops[stops.length - 1]!;

  const index = stops.findIndex((stop) => stop === from || stop.contains(from));
  if (index !== -1) {
    const next = backwards ? index - 1 : index + 1;
    if (next >= 0 && next < stops.length) return null;
    return backwards ? last : stops[0]!;
  }

  const order = Array.from(overlay.querySelectorAll("*"));
  // -1 when focus is on the overlay itself: every stop follows it.
  const position = order.indexOf(from);
  const side = stops.filter((stop) =>
    backwards ? order.indexOf(stop) < position : order.indexOf(stop) > position,
  );
  if (side.length === 0) return backwards ? last : stops[0]!;
  return backwards ? side[side.length - 1]! : side[0]!;
}

/** How many open dialogs want each element inert. */
const claims = new Map<Element, number>();

function claim(element: Element): void {
  const owners = claims.get(element) ?? 0;
  claims.set(element, owners + 1);
  if (owners === 0) element.setAttribute("inert", "");
}

function release(element: Element): void {
  const owners = claims.get(element) ?? 0;
  if (owners > 1) {
    claims.set(element, owners - 1);
    return;
  }
  claims.delete(element);
  element.removeAttribute("inert");
}

/**
 * Makes every sibling of `overlay` inert and returns the matching release.
 *
 * Claims are counted, so dialogs can stack: one that opens on top of another
 * makes the dialog below inert and hands it back untouched, and a dialog that
 * closes under a newer one leaves the background inert for the newer one.
 */
export function holdBackground(overlay: HTMLElement): () => void {
  const parent = overlay.parentElement;
  if (!parent) return () => {};

  const held: Element[] = [];
  const hold = (element: Element) => {
    if (element === overlay || element.hasAttribute(PASSTHROUGH)) return;
    claim(element);
    held.push(element);
  };
  for (const sibling of Array.from(parent.children)) hold(sibling);

  // React can swap a background child while the dialog is open (the reader
  // pane mounting after an account is added, for one). A sibling that arrives
  // later has to be held too, or it becomes a way out of the dialog.
  const Observer = observerFor(overlay.ownerDocument);
  const observer = Observer
    ? new Observer((records) => {
        for (const record of records) {
          for (const node of Array.from(record.addedNodes)) {
            if (node.nodeType !== 1 || node.parentElement !== parent) continue;
            const element = node as Element;
            // A dialog that opens on top of this one is not background: it
            // brings its own trap, which makes this dialog inert until it
            // closes.
            if (element.matches(DIALOG) || element.querySelector(DIALOG)) continue;
            hold(element);
          }
        }
      })
    : null;
  observer?.observe(parent, { childList: true });

  return () => {
    observer?.disconnect();
    for (const element of held) release(element);
  };
}

function observerFor(doc: Document): typeof MutationObserver | null {
  const fromView = doc.defaultView?.MutationObserver;
  if (fromView) return fromView;
  return typeof MutationObserver === "function" ? MutationObserver : null;
}

/**
 * Holds focus inside `overlay` until the returned function runs: the
 * background goes inert, Tab wraps, and focus comes back to `opener`.
 *
 * `opener` defaults to whatever is focused when the trap starts, which is the
 * control that opened the dialog unless the dialog's own `autoFocus` already
 * moved focus; `useModalFocus` passes the right one.
 */
export function trapModalFocus(
  overlay: HTMLElement,
  opener: Element | null = overlay.ownerDocument.activeElement,
): () => void {
  const doc = overlay.ownerDocument;
  const releaseBackground = holdBackground(overlay);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as Element | null;
    if (!target || target.nodeType !== 1 || !overlay.contains(target)) return;
    const next = nextTabStop(overlay, target, event.shiftKey);
    if (!next) return;
    event.preventDefault();
    next.focus();
  };
  doc.addEventListener("keydown", onKeyDown, true);

  // Focus has to be inside the dialog while it is open. `autoFocus` normally
  // already put it there; when it did not, and whatever held focus just went
  // inert with the background, take it in.
  const active = doc.activeElement;
  if (!active || !overlay.contains(active) || active.closest("[inert]")) {
    focusDialog(overlay);
  }

  return () => {
    doc.removeEventListener("keydown", onKeyDown, true);
    releaseBackground();
    // Hand the keyboard back to whatever opened the dialog, unless it is gone
    // or a dialog that is still open holds it.
    if (canTakeFocus(opener) && !overlay.contains(opener)) opener.focus();
  };
}

/**
 * Moves focus to the dialog itself rather than to its first control: a close
 * button is a poor place to land, and a screen reader announces the dialog's
 * name and role before the user tabs into it.
 */
function focusDialog(overlay: HTMLElement): void {
  const dialog = overlay.querySelector<HTMLElement>(DIALOG);
  const target = dialog ?? focusableWithin(overlay)[0] ?? overlay;
  if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
  target.focus();
}

function canTakeFocus(element: Element | null): element is HTMLElement {
  return (
    !!element &&
    element.nodeType === 1 &&
    element !== element.ownerDocument.body &&
    element.isConnected &&
    !element.hasAttribute("disabled") &&
    !element.closest("[inert]") &&
    typeof (element as HTMLElement).focus === "function"
  );
}

/**
 * Keeps focus inside the overlay for as long as `active`.
 *
 * A dialog that stays mounted and returns `null` while closed passes its own
 * open flag; one that is only mounted while open needs no second argument.
 */
export function useModalFocus(overlayRef: RefObject<HTMLElement | null>, active = true): void {
  // React's `autoFocus` moves focus while the dialog commits, before any
  // effect runs, so by the time the trap starts, the control that opened the
  // dialog is no longer focused. The render that opens it is the last moment
  // it still is.
  const opener = useRef<Element | null>(null);
  const wasActive = useRef(false);
  if (active !== wasActive.current) {
    wasActive.current = active;
    opener.current = active && typeof document !== "undefined" ? document.activeElement : null;
  }

  useEffect(() => {
    const overlay = overlayRef.current;
    if (!active || !overlay) return;
    return trapModalFocus(overlay, opener.current);
  }, [overlayRef, active]);
}
