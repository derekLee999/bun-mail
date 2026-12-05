import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Immediate tooltips for buttons and icons.
 *
 * A `title` attribute is the only tooltip most controls have, and the system
 * one only appears after a delay. This layer shows the same text as soon as
 * the pointer is on the control: while the pointer is there it takes the
 * `title` off (so the system tooltip never appears on top) and puts it back
 * when the pointer leaves, which keeps it available to assistive technology.
 *
 * Text that merely carries a longer version of itself in `title` (avatars,
 * dates, truncated names) keeps the system tooltip: an instant one would
 * follow the pointer across every list row.
 */
const TOOLTIP_TARGETS = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "summary",
  '[role="button"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="tab"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="separator"]',
  '[role="slider"]',
]
  .map((tag) => `${tag}[title]`)
  .join(", ");

/**
 * Controls that do not get this tooltip: ones that already show a hint of
 * their own, and the account and folder entries of the sidebar, where a
 * tooltip on every row gets in the way of reading the list.
 */
const EXCLUDED = ".translate-control, .sidebar-scroll";

const GAP = 8;
const EDGE = 6;
/**
 * How long the tooltip stays after the pointer leaves a control. Toolbars
 * have small gaps between their buttons, and without this the tooltip would
 * vanish and reappear every time the pointer crossed one.
 */
const HIDE_DELAY = 120;

interface Active {
  element: HTMLElement;
  text: string;
}

interface Position {
  left: number;
  top: number;
}

export default function TooltipLayer() {
  const [active, setActive] = useState<Active | null>(null);
  const [position, setPosition] = useState<Position | null>(null);
  const activeRef = useRef<Active | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  /** `hide` of the listener effect, for the tracking loop below. */
  const hideRef = useRef<() => void>(() => {});

  useEffect(() => {
    let observer: MutationObserver | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;

    const stopWatching = () => {
      observer?.disconnect();
      observer = null;
    };

    const release = (current: Active) => {
      stopWatching();
      if (current.element.isConnected) {
        current.element.setAttribute("title", current.text);
      }
    };

    const hide = () => {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
      const current = activeRef.current;
      if (!current) return;
      activeRef.current = null;
      release(current);
      setActive(null);
    };

    const cancelHide = () => {
      if (!hideTimer) return;
      clearTimeout(hideTimer);
      hideTimer = null;
    };

    /** Leaves the tooltip up for a moment: see `HIDE_DELAY`. */
    const hideSoon = () => {
      const current = activeRef.current;
      if (!current || hideTimer) return;
      // The described control has no `title` while the pointer is on it, so
      // moving over its icon looks like "no tooltip here". The hover state is
      // what says whether the pointer really left it.
      if (current.element.matches(":hover")) return;
      hideTimer = setTimeout(() => {
        hideTimer = null;
        hide();
      }, HIDE_DELAY);
    };

    const show = (element: HTMLElement) => {
      cancelHide();
      const current = activeRef.current;
      if (current?.element === element) return;
      const text = element.getAttribute("title");
      if (!text || !text.trim()) {
        // A control without a title describes nothing.
        hideSoon();
        return;
      }
      // Moving straight from one control to the next keeps the tooltip
      // mounted and only swaps its text, so nothing flashes.
      if (current) release(current);
      element.removeAttribute("title");
      const next: Active = { element, text };
      activeRef.current = next;
      setActive(next);
      // A re-render can put a new title (or `disabled`) on the control while
      // the pointer rests on it; keep the text in step and never let the
      // system tooltip join in.
      observer = new MutationObserver(() => {
        const current = activeRef.current;
        if (!current || current.element !== element) return;
        if (element.hasAttribute("disabled")) {
          hide();
          return;
        }
        const title = element.getAttribute("title");
        if (title === null) return;
        element.removeAttribute("title");
        if (title !== current.text) {
          current.text = title;
          setActive({ ...current });
        }
      });
      observer.observe(element, { attributes: true, attributeFilter: ["title", "disabled"] });
    };

    const targetOf = (node: EventTarget | null): HTMLElement | null => {
      if (!(node instanceof Element)) return null;
      const found = node.closest(TOOLTIP_TARGETS);
      if (!(found instanceof HTMLElement) || found.closest(EXCLUDED)) return null;
      return found;
    };

    const onOver = (event: PointerEvent) => {
      const current = activeRef.current;
      if (current && event.target instanceof Node && current.element.contains(event.target)) {
        // Still on the control the tooltip describes.
        cancelHide();
        return;
      }
      const element = targetOf(event.target);
      if (!element) {
        hideSoon();
        return;
      }
      show(element);
    };

    const onOut = (event: PointerEvent) => {
      const current = activeRef.current;
      if (!current) return;
      const related = event.relatedTarget;
      if (related instanceof Node && current.element.contains(related)) return;
      hideSoon();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Tab") hide();
    };

    hideRef.current = hide;
    document.addEventListener("pointerover", onOver, true);
    document.addEventListener("pointerout", onOut, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("wheel", hide, { capture: true, passive: true });
    window.addEventListener("blur", hide);
    return () => {
      document.removeEventListener("pointerover", onOver, true);
      document.removeEventListener("pointerout", onOut, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("wheel", hide, true);
      window.removeEventListener("blur", hide);
      hide();
    };
  }, []);

  useLayoutEffect(() => {
    if (!active) {
      setPosition(null);
      return;
    }
    const place = () => {
      const current = activeRef.current;
      const tip = tipRef.current;
      if (!current || !tip) return;
      if (!current.element.isConnected) {
        // The control went away under the pointer (a menu closed, a toolbar
        // disappeared); nothing is left to describe.
        hideRef.current();
        return;
      }
      const rect = current.element.getBoundingClientRect();
      const width = tip.offsetWidth;
      const height = tip.offsetHeight;
      const centered = rect.left + rect.width / 2 - width / 2;
      const left = Math.max(EDGE, Math.min(centered, window.innerWidth - width - EDGE));
      // Above the control, or below it when there is no room at the top.
      const above = rect.top - GAP - height;
      const top = above >= EDGE ? above : rect.bottom + GAP;
      setPosition((previous) =>
        previous && previous.left === left && previous.top === top
          ? previous
          : { left, top },
      );
    };
    place();
    // Keep the tooltip on its control while it is shown: the layout can move
    // under a resting pointer.
    let frame = requestAnimationFrame(function track() {
      place();
      frame = requestAnimationFrame(track);
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);

  if (!active) return null;
  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      className="app-tooltip"
      style={
        position
          ? { left: position.left, top: position.top }
          : { left: -9999, top: -9999, visibility: "hidden" }
      }
    >
      {active.text}
    </div>,
    document.body,
  );
}
