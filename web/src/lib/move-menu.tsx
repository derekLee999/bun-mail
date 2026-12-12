// The small "Move to…" folder list shared by the reader toolbar, the list
// batch bar and the row context menu. It only renders: the caller decides
// which folders are offered and what picking one does.

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { Mailbox } from "@shared/types";
import { mailboxDisplayName } from "./format.ts";
import { useCurrentLocale } from "./useLocale.ts";
import { FolderIcon } from "../components/Icons.tsx";

export interface MoveFolderGroup {
  accountId: string;
  /** Heading above the folders; empty for a single account. */
  label: string;
  /** Folders that can be picked. */
  folders: Mailbox[];
  /** Folders that sit below another folder, listed under it. */
  nested: Array<{ parent: Mailbox; folders: Mailbox[] }>;
}

interface MoveMenuProps {
  groups: MoveFolderGroup[];
  /** Preferred top-left corner in viewport pixels. */
  x: number;
  y: number;
  onPick: (accountId: string, path: string) => void;
  onClose: () => void;
}

const MENU_WIDTH = 216;
const ITEM_HEIGHT = 32;
const LABEL_HEIGHT = 26;
const PADDING = 14;

export default function MoveMenu({ groups, x, y, onPick, onClose }: MoveMenuProps) {
  const { t } = useTranslation();
  const locale = useCurrentLocale();
  // A click anywhere else, a scroll, a resize or Escape dismisses the list,
  // matching the account and thread menus.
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

  const empty = groups.every((group) => group.folders.length === 0);
  const height =
    PADDING +
    groups.reduce(
      (sum, group) =>
        sum +
        (group.label ? LABEL_HEIGHT : 0) +
        Math.max(1, group.folders.length) * ITEM_HEIGHT,
      0,
    );
  const left = Math.max(8, Math.min(x, window.innerWidth - MENU_WIDTH - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - height - 8));

  return createPortal(
    <div
      className="account-context-menu move-menu"
      style={{ left, top }}
      role="menu"
      aria-label={t("list.moveMenu.label")}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {empty ? (
        <div className="move-menu-empty">{t("list.moveMenu.empty")}</div>
      ) : (
        groups.map((group) => (
          <div className="move-menu-group" key={group.accountId || group.label}>
            {group.label ? <div className="move-menu-label">{group.label}</div> : null}
            {group.folders.map((folder) => (
              <button
                key={`${group.accountId}:${folder.path}`}
                type="button"
                role="menuitem"
                className="context-menu-item"
                title={folder.path}
                onClick={() => {
                  onClose();
                  onPick(group.accountId, folder.path);
                }}
              >
                <FolderIcon size={15} />
                <span className="move-menu-name">{mailboxDisplayName(folder, locale)}</span>
              </button>
            ))}
            {group.nested.map((section) => (
              <div className="move-menu-section" key={section.parent.path}>
                <div className="move-menu-label is-section">
                  <FolderIcon size={13} />
                  <span>{mailboxDisplayName(section.parent, locale)}</span>
                </div>
                {section.folders.map((folder) => (
                  <button
                    key={`${group.accountId}:${folder.path}`}
                    type="button"
                    role="menuitem"
                    className="context-menu-item is-child"
                    title={folder.path}
                    onClick={() => {
                      onClose();
                      onPick(group.accountId, folder.path);
                    }}
                  >
                    <FolderIcon size={15} />
                    <span className="move-menu-name">{mailboxDisplayName(folder, locale)}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        ))
      )}
    </div>,
    document.body,
  );
}
