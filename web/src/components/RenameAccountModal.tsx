import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Account } from "@shared/types";
import { api } from "../api.ts";
import { i18n } from "../i18n.ts";
import { describeError } from "../lib/errors.ts";
import { useModalFocus } from "../lib/modal-focus.ts";
import { CloseIcon, EditIcon } from "./Icons.tsx";

interface RenameAccountModalProps {
  account: Account;
  onClose: () => void;
  onDone: () => void;
}

export default function RenameAccountModal({
  account,
  onClose,
  onDone,
}: RenameAccountModalProps) {
  const { t } = useTranslation();
  const [name, setName] = useState(account.displayName);
  const [senderName, setSenderName] = useState(account.senderName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  useModalFocus(overlayRef);

  useEffect(() => {
    setName(account.displayName);
    setSenderName(account.senderName);
    setError(null);
    setBusy(false);
  }, [account.id, account.displayName, account.senderName]);

  const trimmedName = name.trim();
  const trimmedSenderName = senderName.trim();
  const effectiveSenderName = trimmedSenderName || trimmedName;

  const submit = async () => {
    if (!trimmedName) {
      setError(i18n.t("accounts.rename.nameRequired"));
      return;
    }
    if (trimmedName === account.displayName && trimmedSenderName === account.senderName) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.setAccountNames(account.id, {
        displayName: trimmedName,
        senderName: trimmedSenderName,
      });
      onDone();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      ref={overlayRef}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="modal rename"
        role="dialog"
        aria-modal="true"
        aria-label={t("accounts.rename.title")}
      >
        <header className="modal-header">
          <div className="modal-title">
            <span className="rename-mark">
              <EditIcon size={16} />
            </span>
            <h2>{t("accounts.rename.title")}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} title={t("common.close")}>
            <CloseIcon size={18} />
          </button>
        </header>

        <p className="reauth-account">{account.email}</p>

        <div className="name-fields">
          <div className="field-row">
            <label className="field">
              <span>{t("accounts.add.displayName")}</span>
              <input
                type="text"
                autoFocus
                maxLength={60}
                placeholder={t("accounts.add.displayNamePlaceholder")}
                value={name}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void submit();
                }}
              />
            </label>

            <label className="field">
              <span>{t("accounts.add.senderName")}</span>
              <input
                type="text"
                maxLength={60}
                placeholder={trimmedName || t("accounts.rename.senderPlaceholder")}
                value={senderName}
                onChange={(event) => setSenderName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void submit();
                }}
              />
            </label>
          </div>

          <p className="field-hint">
            {t("accounts.rename.hint")}
            {trimmedSenderName
              ? t("accounts.rename.followHint")
              : t("accounts.rename.usesHint", {
                  name: effectiveSenderName || t("accounts.add.displayName"),
                })}
          </p>
        </div>

        {error && <div className="form-error">{error}</div>}

        <footer className="modal-footer">
          <span className="privacy-note"></span>
          <div className="modal-buttons">
            <button type="button" className="secondary" onClick={onClose} disabled={busy}>
              {t("common.cancel")}
            </button>
            <button type="button" className="primary" onClick={submit} disabled={busy}>
              {busy ? <span className="spinner" /> : null}
              {t(busy ? "common.saving" : "common.save")}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
