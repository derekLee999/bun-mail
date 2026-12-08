import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";

interface ListResizerProps {
  /** The list pane the divider resizes; measured when a gesture starts. */
  paneRef: RefObject<HTMLElement | null>;
  /** Width currently visible in the layout, used for the ARIA value. */
  value: number;
  minWidth: number;
  maxWidth: number;
  /** `commit` is true when the gesture ends and the width should be remembered. */
  onResize: (width: number, commit: boolean) => void;
  /** Double-clicking restores the layout default. */
  onReset: () => void;
}

const KEYBOARD_STEP = 16;
const KEYBOARD_LARGE_STEP = 48;

interface DragState {
  pointerId: number;
  startX: number;
  startWidth: number;
  width: number;
}

/**
 * Draggable divider between the thread list and the reader. The handle is a
 * thin strip centred on the existing pane border, so the glass layout is
 * unchanged until the pointer hovers it. Pointer capture keeps the gesture
 * alive while the cursor runs over either pane; arrow keys adjust the width
 * when the divider has focus, and a double-click restores the default.
 */
export default function ListResizer({
  paneRef,
  value,
  minWidth,
  maxWidth,
  onResize,
  onReset,
}: ListResizerProps) {
  const { t } = useTranslation();
  const [dragging, setDragging] = useState(false);
  const drag = useRef<DragState | null>(null);

  // The whole window shows the resize cursor while dragging, including the
  // parts of the app the captured pointer passes over.
  useEffect(() => {
    if (!dragging) return;
    document.body.classList.add("list-resizing");
    return () => document.body.classList.remove("list-resizing");
  }, [dragging]);

  const measurePane = () => paneRef.current?.getBoundingClientRect().width ?? value;

  const clamp = (width: number) => Math.min(maxWidth, Math.max(minWidth, width));

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    const startWidth = measurePane();
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth,
      width: startWidth,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || event.pointerId !== state.pointerId) return;
    const width = clamp(state.startWidth + (event.clientX - state.startX));
    if (width === state.width) return;
    state.width = width;
    onResize(width, false);
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || event.pointerId !== state.pointerId) return;
    drag.current = null;
    setDragging(false);
    const handle = event.currentTarget;
    if (handle.hasPointerCapture(event.pointerId)) {
      handle.releasePointerCapture(event.pointerId);
    }
    onResize(state.width, true);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!direction) return;
    event.preventDefault();
    const step = event.shiftKey ? KEYBOARD_LARGE_STEP : KEYBOARD_STEP;
    onResize(clamp(measurePane() + direction * step), true);
  };

  return (
    <div
      className={`list-resizer${dragging ? " dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={t("list.resizer.label")}
      aria-valuemin={Math.round(minWidth)}
      aria-valuemax={Math.round(maxWidth)}
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      title={t("list.resizer.title")}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onLostPointerCapture={finishDrag}
      onKeyDown={handleKeyDown}
      onDoubleClick={onReset}
    />
  );
}
