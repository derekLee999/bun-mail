// Right-click menu over a picture in the message body. A picture wrapped in
// an article link opens that link on a normal click, so this menu is the way
// to look at the picture itself (and to open the link deliberately).

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ExternalLinkIcon, ImageIcon } from "./Icons.tsx";

interface ImageMenuProps {
  /** Preferred top-left corner in viewport pixels. */
  x: number;
  y: number;
  canOpenLink: boolean;
  onView: () => void;
  onOpenLink: () => void;
  onClose: () => void;
}

// Matches `.account-context-menu`'s min-width, so the clamp keeps it on screen.
const MENU_WIDTH = 188;
const ITEM_HEIGHT = 34;
const PADDING = 8;

export default function ImageMenu({
  x,
  y,
  canOpenLink,
  onView,
  onOpenLink,
  onClose,
}: ImageMenuProps) {
  const { t } = useTranslation();

  // A click anywhere else, a scroll, a resize or Escape dismisses the menu,
  // matching the account and folder menus.
  useEffect(() => {
    const close = () => onClose();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const height = PADDING + (canOpenLink ? 2 : 1) * ITEM_HEIGHT;
  const left = Math.max(8, Math.min(x, window.innerWidth - MENU_WIDTH - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - height - 8));

  return createPortal(
    <div
      className="account-context-menu image-menu"
      style={{ left, top, width: MENU_WIDTH }}
      role="menu"
      aria-label={t("reader.lightbox.actions")}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <button
        type="button"
        role="menuitem"
        className="context-menu-item"
        onClick={() => {
          onClose();
          onView();
        }}
      >
        <ImageIcon size={15} />
        <span>{t("reader.lightbox.viewImage")}</span>
      </button>
      {canOpenLink ? (
        <button
          type="button"
          role="menuitem"
          className="context-menu-item"
          onClick={() => {
            onClose();
            onOpenLink();
          }}
        >
          <ExternalLinkIcon size={15} />
          <span>{t("reader.lightbox.openLink")}</span>
        </button>
      ) : null}
    </div>,
    document.body,
  );
}
