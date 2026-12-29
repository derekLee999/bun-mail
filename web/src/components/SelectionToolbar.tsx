import { useLayoutEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  SparklesIcon,
} from "./Icons.tsx";
import TranslateIcon from "./TranslateIcon.tsx";
import {
  placeFloatingBox,
  type AnchorRect,
  type FloatingPosition,
} from "../lib/floating-position.ts";
import type { SelectionSecondary } from "../lib/selection-text.ts";

interface SelectionToolbarProps {
  /** The caret line the pill hangs from, in viewport coordinates. */
  anchor: AnchorRect;
  /** The contextual action between Copy and Explain, when one applies. */
  secondary: SelectionSecondary | null;
  /** AI is configured; without it the Explain action is not offered. */
  explainAvailable: boolean;
  copied: boolean;
  /** The controller watches this element to tell its own clicks apart. */
  toolbarRef: RefObject<HTMLDivElement | null>;
  onCopy: () => void;
  onOpen: () => void;
  onTranslate: () => void;
  onExplain: () => void;
}

/**
 * The pill that follows a text selection in the reader. Copy comes first,
 * Explain last, and the middle action changes to match the selection: a link
 * opens, text still in the mail's language translates.
 *
 * It is portaled to the body and positioned from the caret line, so it is not
 * clipped by the scrolling reader. Buttons keep the selection alive by not
 * taking the mousedown.
 */
export default function SelectionToolbar({
  anchor,
  secondary,
  explainAvailable,
  copied,
  toolbarRef,
  onCopy,
  onOpen,
  onTranslate,
  onExplain,
}: SelectionToolbarProps) {
  const { t } = useTranslation();
  const [position, setPosition] = useState<FloatingPosition | null>(null);

  useLayoutEffect(() => {
    const element = toolbarRef.current;
    if (!element) return;

    const place = () => {
      const rect = element.getBoundingClientRect();
      setPosition(
        placeFloatingBox(
          anchor,
          { width: rect.width, height: rect.height },
          { width: window.innerWidth, height: window.innerHeight },
          9,
          8,
        ),
      );
    };

    place();
    // The copy label changes width; keeping the measured position in sync
    // stops the pill from drifting away from the caret line.
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor, copied, explainAvailable, secondary, toolbarRef]);

  if (typeof document === "undefined") return null;

  const copyLabel = t(
    copied ? "reader.selection.copied" : "reader.selection.copy",
  );

  const stopSelectionLoss = (event: { preventDefault: () => void }) => {
    // A mousedown would collapse the selection before the click fires.
    event.preventDefault();
  };

  return createPortal(
    <div
      ref={toolbarRef}
      className={`selection-toolbar ${position ? "is-placed" : ""}`}
      style={{
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        visibility: position ? "visible" : "hidden",
        transformOrigin:
          position?.placement === "below" ? "center top" : "center bottom",
      }}
      role="toolbar"
      aria-label={t("reader.selection.toolbar")}
      data-selection-ui=""
      data-placement={position?.placement}
    >
      <button
        type="button"
        className="selection-action is-copy"
        title={copyLabel}
        aria-label={copyLabel}
        onMouseDown={stopSelectionLoss}
        onClick={onCopy}
      >
        {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
        <span aria-live="polite">{copyLabel}</span>
      </button>

      {secondary === "open" ? (
        <button
          type="button"
          className="selection-action"
          title={t("reader.selection.openInBrowser")}
          aria-label={t("reader.selection.openInBrowser")}
          onMouseDown={stopSelectionLoss}
          onClick={onOpen}
        >
          <ExternalLinkIcon size={14} />
          <span>{t("reader.selection.open")}</span>
        </button>
      ) : secondary === "translate" ? (
        <button
          type="button"
          className="selection-action"
          title={t("reader.selection.translateHint")}
          aria-label={t("reader.selection.translateHint")}
          onMouseDown={stopSelectionLoss}
          onClick={onTranslate}
        >
          <TranslateIcon size={14} />
          <span>{t("reader.selection.translate")}</span>
        </button>
      ) : null}

      {explainAvailable ? (
        <>
          <span className="selection-toolbar-divider" aria-hidden="true" />
          <button
            type="button"
            className="selection-action is-ai"
            title={t("reader.selection.explainHint")}
            aria-label={t("reader.selection.explainHint")}
            onMouseDown={stopSelectionLoss}
            onClick={onExplain}
          >
            <span className="selection-ai-mark" aria-hidden="true">
              <SparklesIcon size={12} />
            </span>
            <span>{t("reader.selection.explain")}</span>
          </button>
        </>
      ) : null}
    </div>,
    document.body,
  );
}
