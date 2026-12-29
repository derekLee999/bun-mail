import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { TranslateTarget } from "@shared/translate";
import { api } from "../api.ts";
import { copyText } from "../lib/clipboard.ts";
import { ApiError, describeError } from "../lib/errors.ts";
import {
  collapseSpace,
  linkTargetForSelection,
  selectionSecondary,
} from "../lib/selection-text.ts";
import { translateTextCached } from "../lib/translate/client.ts";
import type { AnchorRect } from "../lib/floating-position.ts";
import SelectionToolbar from "./SelectionToolbar.tsx";
import SelectionPanel, {
  type SelectionInsightMode,
  type SelectionInsightState,
} from "./SelectionPanel.tsx";

/** Where text may be selected to raise the pill. */
const ELIGIBLE_SELECTOR = ".mail-html, .mail-text, .reader-subject";
/** Longer selections keep Copy only; AI and translation need a phrase. */
const MAX_SELECTION_CHARS = 3_000;
/** The block whose text becomes the explanation's context. */
const BLOCK_SELECTOR = [
  "p", "li", "td", "th", "blockquote", "pre", "h1", "h2", "h3", "h4",
  ".mail-text",
].join(", ");
const CONTEXT_RADIUS = 320;

interface ReaderTextSelection {
  /** Exact text for copy and requests. */
  text: string;
  /** Whitespace-collapsed text for the pill's card. */
  display: string;
  url: string | null;
  /** The paragraph around the selection, sent to the AI for context. */
  context: string;
  anchor: AnchorRect;
  /** The selection is too long for the AI/translate actions, only Copy/Open. */
  tooLong: boolean;
  /** The mail element that held the selection, for returning focus on close. */
  host: Element;
}

function elementAt(node: Node | null): Element | null {
  if (!node) return null;
  if (node.nodeType === 1) return node as Element;
  return node.parentElement;
}

/**
 * Move focus to the mail text a dismissed selection came from. The element is
 * made programmatically focusable; the temporary attribute keeps the browser
 * from drawing a focus ring around a whole mail body.
 */
function focusAfterDismiss(host: Element | null): void {
  if (!(host instanceof HTMLElement) || !host.isConnected) return;
  const hadTabIndex = host.hasAttribute("tabindex");
  if (!hadTabIndex) host.setAttribute("tabindex", "-1");
  host.setAttribute("data-selection-return-focus", "");
  host.focus({ preventScroll: true });
  const cleanup = () => {
    host.removeEventListener("blur", cleanup);
    if (!hadTabIndex) host.removeAttribute("tabindex");
    host.removeAttribute("data-selection-return-focus");
  };
  host.addEventListener("blur", cleanup);
}

/**
 * The caret at the focus end of the selection. That is where the user stopped
 * dragging, so the pill sits under the eye rather than over the middle of a
 * long multi-line selection.
 */
function caretAnchor(selection: Selection): AnchorRect | null {
  if (!selection.focusNode) return null;
  try {
    const caret = document.createRange();
    caret.setStart(selection.focusNode, selection.focusOffset);
    caret.collapse(true);
    const rect = caret.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    return {
      left: rect.left,
      right: rect.left,
      top: rect.top,
      bottom: rect.bottom > rect.top ? rect.bottom : rect.top + 18,
    };
  } catch {
    return null;
  }
}

function anchorForSelection(
  selection: Selection,
  range: Range,
  fast: boolean,
): AnchorRect | null {
  if (fast) {
    // A very long range can cover thousands of client rects. Its Copy pill
    // only needs the caret (or the range's bounding box) to hang from.
    const caret = caretAnchor(selection);
    if (caret) return caret;
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
    };
  }
  const rects = [...range.getClientRects()].filter(
    (rect) => rect.width > 0 && rect.height > 0,
  );
  // One line: center the pill over the selected phrase. Several lines: follow
  // the caret, because the middle of the union can be far from the text.
  if (rects.length === 1) {
    const rect = rects[0]!;
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
    };
  }
  const caret = caretAnchor(selection);
  if (caret) return caret;
  if (rects.length > 0) {
    const rect = rects[rects.length - 1]!;
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
    };
  }
  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return null;
  return {
    left: rect.left,
    right: rect.right,
    top: rect.top,
    bottom: rect.bottom,
  };
}

/**
 * A window of the surrounding sentence/paragraph. The model needs the
 * sentence to tell a word's meaning apart from its dictionary entry, but a
 * whole marketing mail would bury it.
 */
function contextAround(range: Range, text: string): string {
  const start = elementAt(range.startContainer);
  const host = start?.closest(ELIGIBLE_SELECTOR);
  if (!start || !host) return "";
  const block = start.closest(BLOCK_SELECTOR) ?? host;
  const full = (block.textContent ?? "").replace(/\s+/g, " ").trim();
  if (!full) return "";
  const needle = text.replace(/\s+/g, " ").trim().slice(0, 120);
  let index = needle ? full.indexOf(needle) : -1;
  if (index < 0 && needle) index = full.indexOf(needle.slice(0, 40));
  if (index < 0) return full.slice(0, 900);
  return full.slice(
    Math.max(0, index - CONTEXT_RADIUS),
    Math.min(full.length, index + needle.length + CONTEXT_RADIUS),
  );
}

function readReaderSelection(): ReaderTextSelection | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }
  const range = selection.getRangeAt(0);
  const text = selection.toString().trim();
  if (!text) return null;
  const tooLong = text.length > MAX_SELECTION_CHARS;

  const start = elementAt(range.startContainer);
  const end = elementAt(range.endContainer);
  if (!start || !end) return null;
  const startHost = start.closest(ELIGIBLE_SELECTOR);
  const endHost = end.closest(ELIGIBLE_SELECTOR);
  if (!startHost || !endHost) return null;
  if (startHost.closest("[data-selection-ui]")) return null;

  // Selecting the visible words of a link opens the link behind them; a URL
  // that was only typed in the mail is still recognized from its text. A drag
  // that begins or ends inside a link counts too: WebKit and Chromium keep
  // link drags from starting on the glyphs themselves, so crossing into the
  // link from the word before it is the usual way to select one.
  const startLink = start.closest("a[href]");
  const endLink = end.closest("a[href]");
  let href: string | null = null;
  if (startLink && endLink) {
    href = startLink === endLink ? startLink.getAttribute("href") : null;
  } else {
    href = (startLink ?? endLink)?.getAttribute("href") ?? null;
  }
  const url = linkTargetForSelection(href, text);

  const anchor = anchorForSelection(selection, range, tooLong);
  if (!anchor) return null;

  // A pill under the subject line would sit on top of the account row. Hang
  // it below the whole header instead; the subject itself stays readable.
  let measured = anchor;
  if (start.closest(".reader-subject")) {
    const header = start.closest(".reader-header");
    if (header) {
      const headerRect = header.getBoundingClientRect();
      measured = {
        ...measured,
        bottom: Math.max(measured.bottom, headerRect.bottom),
      };
    }
  }

  return {
    text,
    display: tooLong ? `${text.slice(0, 120).trim()}…` : collapseSpace(text),
    url,
    context: tooLong ? "" : contextAround(range, text),
    anchor: measured,
    tooLong,
    host: startHost,
  };
}

interface ReaderSelectionProps {
  /** A new thread starts with no selection and no open card. */
  threadKey: string | number;
  subject: string;
  translateTarget: TranslateTarget;
  /** The thread's translate action is offered for this mail. */
  translatable: boolean;
  /** An AI provider is active and verified; without one Explain is hidden. */
  aiAvailable: boolean;
  /** Ask the app to re-read the AI provider status after a request fails. */
  onAiStatusRefresh?: () => void;
  onOpenSettings?: () => void;
}

/**
 * The reader's selection layer: it watches selections inside the subject and
 * message bodies, shows the action pill, and opens one floating card for the
 * AI explanation or translation. Right-clicking a selection raises the same
 * pill; the native menu is suppressed there, as before.
 */
export default function ReaderSelection({
  threadKey,
  subject,
  translateTarget,
  translatable,
  aiAvailable,
  onAiStatusRefresh,
  onOpenSettings,
}: ReaderSelectionProps) {
  const [selection, setSelection] = useState<ReaderTextSelection | null>(null);
  const [insight, setInsight] = useState<SelectionInsightState | null>(null);
  const [copied, setCopied] = useState(false);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const insightRef = useRef<SelectionInsightState | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestRef = useRef(0);
  const copyTimer = useRef<number | null>(null);

  insightRef.current = insight;

  const closeAll = useCallback(() => {
    requestRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setSelection(null);
    setInsight(null);
    setCopied(false);
  }, []);

  const dismissSelection = useCallback(
    (restoreFocus?: boolean) => {
      const host = selection?.host ?? null;
      // An explicit close must not leave a live DOM range for the delayed
      // selection read to pick up again (Escape, Open, close button).
      window.getSelection()?.removeAllRanges();
      closeAll();
      if (restoreFocus) {
        window.requestAnimationFrame(() => focusAfterDismiss(host));
      }
    },
    [closeAll, selection?.host],
  );

  // A different subject, target language or thread invalidates both the
  // selected range and any answer already on screen.
  useEffect(() => {
    closeAll();
  }, [threadKey, subject, translateTarget, closeAll]);

  useEffect(() => {
    return () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      abortRef.current?.abort();
    };
  }, []);

  // Re-capturing the same selection happens after a click; only a different
  // text should clear the "Copied" feedback.
  useEffect(() => {
    setCopied(false);
  }, [selection?.text]);

  // The selection events of a drag arrive many times; a short quiet period
  // keeps the pill from flickering while the pointer is still moving.
  useEffect(() => {
    let timer: number | null = null;
    const schedule = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        if (insightRef.current) return;
        setSelection(readReaderSelection());
      }, 120);
    };
    document.addEventListener("selectionchange", schedule);
    window.addEventListener("mouseup", schedule);
    window.addEventListener("keyup", schedule);
    return () => {
      if (timer) window.clearTimeout(timer);
      document.removeEventListener("selectionchange", schedule);
      window.removeEventListener("mouseup", schedule);
      window.removeEventListener("keyup", schedule);
    };
  }, []);

  // Clicking anywhere else collapses the selection on its own; dropping the
  // pill at the same time keeps it from hanging over a stale range.
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      // The panel closes itself (and clears both pieces of state) so a click
      // inside it does not unmount the card around the link being clicked.
      if (insightRef.current) return;
      const target = event.target as Node | null;
      if (target && toolbarRef.current?.contains(target)) return;
      setSelection(null);
    };
    window.addEventListener("mousedown", onDown, true);
    return () => window.removeEventListener("mousedown", onDown, true);
  }, []);

  useEffect(() => {
    const onScroll = (event: Event) => {
      if (insightRef.current) {
        const target = event.target;
        if (target instanceof Element && target.closest(".selection-panel")) {
          return;
        }
        closeAll();
        return;
      }
      setSelection(null);
    };
    const onBlur = () => closeAll();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onBlur);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onBlur);
      window.removeEventListener("blur", onBlur);
    };
  }, [closeAll]);

  useEffect(() => {
    if (!selection) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || insightRef.current) return;
      event.preventDefault();
      dismissSelection(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dismissSelection, selection]);

  // The native menu is suppressed over selectable mail, as it was before the
  // floating pill existed. A right-click on a selection raises the pill again.
  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest?.(ELIGIBLE_SELECTOR)) return;
      event.preventDefault();
      if (insightRef.current) return;
      setSelection(readReaderSelection());
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, []);

  const loadInsight = useCallback(
    async (mode: SelectionInsightMode, source: ReaderTextSelection) => {
      const id = ++requestRef.current;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const base: SelectionInsightState = {
        mode,
        status: "loading",
        quote: source.display,
        target: translateTarget,
      };
      setInsight(base);

      try {
        if (mode === "translate") {
          const translation = await translateTextCached(
            source.text,
            translateTarget,
          );
          if (requestRef.current !== id) return;
          setInsight({ ...base, status: "done", translation });
          return;
        }

        const explanation = await api.explain(
          {
            text: source.text,
            context: source.context,
            subject,
            target: translateTarget,
          },
          controller.signal,
        );
        if (requestRef.current !== id) return;
        setInsight({ ...base, status: "done", explanation });
      } catch (error) {
        if (requestRef.current !== id || controller.signal.aborted) return;
        if (mode === "explain" && error instanceof ApiError && error.code === "ai.not_configured") {
          setInsight({ ...base, status: "needsAi" });
          onAiStatusRefresh?.();
          return;
        }
        setInsight({
          ...base,
          status: "error",
          error: describeError(error),
        });
      }
    },
    [onAiStatusRefresh, subject, translateTarget],
  );

  const onCopy = async () => {
    if (!selection) return;
    const ok = await copyText(selection.text);
    if (!ok) return;
    setCopied(true);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1_400);
  };

  const onOpen = () => {
    const url = selection?.url;
    dismissSelection(true);
    if (url) void api.openExternal(url).catch(() => {});
  };

  const openInsight = (mode: SelectionInsightMode) => {
    if (!selection) return;
    void loadInsight(mode, selection);
  };

  const retry = () => {
    if (!selection || !insight) return;
    void loadInsight(insight.mode, selection);
  };

  const openSettings = () => {
    dismissSelection(false);
    onOpenSettings?.();
  };

  if (!selection) return null;

  const secondary = selection.tooLong
    ? null
    : selectionSecondary({
        url: selection.url,
        text: selection.text,
        translatable,
        target: translateTarget,
      });

  return (
    <>
      {!insight ? (
        <SelectionToolbar
          anchor={selection.anchor}
          secondary={secondary}
          explainAvailable={aiAvailable && !selection.tooLong}
          copied={copied}
          toolbarRef={toolbarRef}
          onCopy={() => void onCopy()}
          onOpen={onOpen}
          onTranslate={() => openInsight("translate")}
          onExplain={() => openInsight("explain")}
        />
      ) : (
        <SelectionPanel
          insight={insight}
          anchor={selection.anchor}
          onClose={dismissSelection}
          onRetry={retry}
          onOpenSettings={onOpenSettings ? openSettings : undefined}
        />
      )}
    </>
  );
}
