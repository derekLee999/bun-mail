import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  targetLabelKey,
  type AiSelectionExplanation,
  type TranslateTarget,
} from "@shared/translate";
import { copyText } from "../lib/clipboard.ts";
import {
  placeInsightPanel,
  type AnchorRect,
  type InsightPosition,
} from "../lib/floating-position.ts";
import { collapseSpace } from "../lib/selection-text.ts";
import {
  AlertIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  QuoteIcon,
  SparklesIcon,
} from "./Icons.tsx";
import TranslateIcon from "./TranslateIcon.tsx";

export type SelectionInsightMode = "explain" | "translate";

export type SelectionInsightStatus = "loading" | "done" | "error" | "needsAi";

/** What the floating card is showing: the request, its state, its answer. */
export interface SelectionInsightState {
  mode: SelectionInsightMode;
  status: SelectionInsightStatus;
  quote: string;
  target: TranslateTarget;
  translation?: string;
  explanation?: AiSelectionExplanation;
  /** A human-readable failure, already phrased by `describeError`. */
  error?: string;
}

interface SelectionPanelProps {
  insight: SelectionInsightState;
  anchor: AnchorRect;
  /** Close the card; true when focus should return to the reader. */
  onClose: (restoreFocus?: boolean) => void;
  onRetry: () => void;
  onOpenSettings?: () => void;
}

/** Copy text that keeps the card's sections readable in a note or a chat. */
function explanationText(explanation: AiSelectionExplanation): string {
  const lines: string[] = [];
  if (explanation.translation) lines.push(explanation.translation);
  lines.push(explanation.meaning);
  for (const note of explanation.notes) lines.push(`• ${note}`);
  return lines.join("\n");
}

function PanelHeaderIcon({ mode }: { mode: SelectionInsightMode }) {
  if (mode === "translate") {
    return (
      <span className="selection-panel-mark is-translate" aria-hidden="true">
        <TranslateIcon size={17} />
      </span>
    );
  }
  return (
    <span className="selection-panel-mark is-explain" aria-hidden="true">
      <SparklesIcon size={17} />
    </span>
  );
}

/**
 * The floating explanation/translation window. It is opened from the
 * selection pill, positioned against the same caret line, and closed by a
 * click outside, Escape, or the close button. It is not modal: the mail behind
 * stays where it is, which keeps the selected sentence in view.
 */
export default function SelectionPanel({
  insight,
  anchor,
  onClose,
  onRetry,
  onOpenSettings,
}: SelectionPanelProps) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const focusedRef = useRef(false);
  const [position, setPosition] = useState<InsightPosition | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && panelRef.current?.contains(target)) return;
      onClose(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  useEffect(() => {
    return () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    };
  }, []);

  useLayoutEffect(() => {
    const element = panelRef.current;
    if (!element) return;

    const place = () => {
      const rect = element.getBoundingClientRect();
      setPosition(
        placeInsightPanel(
          anchor,
          { width: rect.width, height: rect.height },
          { width: window.innerWidth, height: window.innerHeight },
          12,
          12,
        ),
      );
    };

    place();
    // The answer arrives after the panel mounts and can be much taller than
    // the loading skeleton; reposition on every size change.
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor, insight]);

  // Move keyboard and screen-reader focus into the card once it is placed.
  useEffect(() => {
    if (!position || focusedRef.current) return;
    focusedRef.current = true;
    panelRef.current?.focus({ preventScroll: true });
  }, [position]);

  if (typeof document === "undefined") return null;

  const isExplain = insight.mode === "explain";
  const explanation = insight.explanation;
  const term =
    isExplain && explanation?.term
      ? collapseSpace(explanation.term)
      : "";
  const quote = collapseSpace(insight.quote);
  const termDiffers =
    term.length > 0 && term.toLocaleLowerCase() !== quote.toLocaleLowerCase();

  const title = isExplain
    ? t("reader.selection.explainTitle")
    : t("reader.selection.translateTitle");
  const subtitle = isExplain
    ? termDiffers
      ? t("reader.selection.baseFormWith", { term })
      : t("reader.selection.explainSubtitle")
    : t("reader.selection.into", {
        language: t(targetLabelKey(insight.target)),
      });

  let announcement: string;
  if (insight.status === "loading") {
    announcement = t(
      isExplain ? "reader.selection.explaining" : "reader.selection.translating",
    );
  } else if (insight.status === "needsAi") {
    announcement = t("reader.selection.aiRequired");
  } else if (insight.status === "error") {
    const failed = t(
      isExplain ? "reader.selection.explainFailed" : "reader.selection.translateFailed",
    );
    announcement = insight.error ? `${failed} ${insight.error}` : failed;
  } else {
    announcement = t(
      isExplain ? "reader.selection.explainDone" : "reader.selection.translateDone",
    );
  }

  const copyValue = isExplain
    ? explanation
      ? explanationText(explanation)
      : ""
    : insight.translation ?? "";
  const copyLabel = isExplain
    ? t("reader.selection.copyExplanation")
    : t("reader.selection.copyTranslation");

  const copy = async () => {
    if (!copyValue) return;
    const ok = await copyText(copyValue);
    if (!ok) return;
    setCopied(true);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1_400);
  };

  const stopSelectionLoss = (event: { preventDefault: () => void }) => {
    event.preventDefault();
  };

  return createPortal(
    <div
      ref={panelRef}
      className={`selection-panel is-${insight.mode} is-${insight.status} ${
        position ? "is-placed" : ""
      }`}
      style={{
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        maxHeight: position?.maxHeight,
        visibility: position ? "visible" : "hidden",
        transformOrigin:
          position?.placement === "below" ? "center top" : "center bottom",
      }}
      role="dialog"
      aria-modal="false"
      aria-label={title}
      tabIndex={-1}
      data-selection-ui=""
      data-placement={position?.placement}
    >
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
      <header className="selection-panel-head">
        <PanelHeaderIcon mode={insight.mode} />
        <div className="selection-panel-heading">
          <div className="selection-panel-title-row">
            <span className="selection-panel-title">{title}</span>
            {isExplain ? (
              <span className="selection-panel-badge">
                {t("reader.selection.aiBadge")}
              </span>
            ) : null}
          </div>
          <span className="selection-panel-subtitle">{subtitle}</span>
        </div>
        <button
          type="button"
          className="selection-panel-close"
          title={t("common.close")}
          aria-label={t("common.close")}
          onClick={() => onClose(true)}
        >
          <CloseIcon size={15} />
        </button>
      </header>

      <div className="selection-panel-quote">
        <QuoteIcon size={13} aria-hidden="true" />
        <span>{quote}</span>
      </div>

      <div className="selection-panel-body">
        {insight.status === "loading" ? (
          <div className="selection-loading">
            <div className="selection-loading-line">
              <span className="spinner" />
              <span>
                {t(
                  isExplain
                    ? "reader.selection.explaining"
                    : "reader.selection.translating",
                )}
              </span>
            </div>
            <span className="selection-skeleton" style={{ width: "92%" }} />
            <span className="selection-skeleton" style={{ width: "74%" }} />
            <span className="selection-skeleton" style={{ width: "46%" }} />
          </div>
        ) : insight.status === "needsAi" ? (
          <div className="selection-needs-ai">
            <p>{t("reader.selection.aiRequired")}</p>
            {onOpenSettings ? (
              <button
                type="button"
                className="primary selection-needs-ai-button"
                onClick={onOpenSettings}
              >
                {t("reader.selection.openSettings")}
              </button>
            ) : null}
          </div>
        ) : insight.status === "error" ? (
          <div className="selection-error">
            <span className="selection-error-icon" aria-hidden="true">
              <AlertIcon size={15} />
            </span>
            <div className="selection-error-copy">
              <strong>
                {t(
                  isExplain
                    ? "reader.selection.explainFailed"
                    : "reader.selection.translateFailed",
                )}
              </strong>
              <p>{insight.error}</p>
            </div>
            <button type="button" className="secondary" onClick={onRetry}>
              {t("app.retry")}
            </button>
          </div>
        ) : isExplain && explanation ? (
          <>
            {explanation.translation ? (
              <div className="selection-result-translation">
                <span className="selection-result-label">
                  {t("reader.selection.translationLabel")}
                </span>
                <p>{explanation.translation}</p>
              </div>
            ) : null}
            <section className="selection-result-block">
              <span className="selection-result-label">
                {t("reader.selection.meaning")}
              </span>
              <p className="selection-result-meaning">{explanation.meaning}</p>
            </section>
            {explanation.notes.length > 0 ? (
              <section className="selection-result-block">
                <span className="selection-result-label">
                  {t("reader.selection.notes")}
                </span>
                <ul className="selection-notes">
                  {explanation.notes.map((note, index) => (
                    <li key={`${index}-${note}`}>
                      <span aria-hidden="true" />
                      {note}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        ) : insight.translation ? (
          <div className="selection-result-translation is-primary">
            <span className="selection-result-label">
              {t("reader.selection.translationLabel")}
            </span>
            <p>{insight.translation}</p>
          </div>
        ) : null}
      </div>

      {insight.status === "done" && copyValue ? (
        <footer className="selection-panel-foot">
          <span className="selection-panel-note">
            {t(
              isExplain
                ? "reader.selection.aiNote"
                : "reader.selection.machineNote",
            )}
          </span>
          <button
            type="button"
            className={`selection-copy-button ${copied ? "is-copied" : ""}`}
            onMouseDown={stopSelectionLoss}
            onClick={() => void copy()}
          >
            {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
            <span aria-live="polite">
              {copied ? t("reader.selection.copied") : copyLabel}
            </span>
          </button>
        </footer>
      ) : null}
    </div>,
    document.body,
  );
}
