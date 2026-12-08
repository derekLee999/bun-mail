import { useCallback, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import {
  BMAIL_MAX_PASSWORD,
  BMAIL_MIN_PASSWORD,
  type AccountExportResult,
} from "@shared/bmail";
import type { Notice } from "@shared/errors.ts";
import { api } from "../api.ts";
import { i18n } from "../i18n.ts";
import { saveAccountsFile, type SavedAccountsFile } from "../lib/accounts-file.ts";
import { describeError, noticeText } from "../lib/errors.ts";
import { useModalFocus } from "../lib/modal-focus.ts";
import {
  AlertIcon,
  CheckIcon,
  CloseIcon,
  EyeIcon,
  EyeOffIcon,
  FileIcon,
  LockIcon,
} from "./Icons.tsx";

interface ExportAccountsModalProps {
  open: boolean;
  accountCount: number;
  onClose: () => void;
}

type Phase = "form" | "saving" | "cancelled" | "done";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function ExportAccountsModal({
  open,
  accountCount,
  onClose,
}: ExportAccountsModalProps) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [phase, setPhase] = useState<Phase>("form");
  const [generated, setGenerated] = useState<AccountExportResult | null>(null);
  const [saved, setSaved] = useState<SavedAccountsFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  useModalFocus(overlayRef, open);

  useEffect(() => {
    if (!open) return;
    setPassword("");
    setConfirmation("");
    setShowPassword(false);
    setPhase("form");
    setGenerated(null);
    setSaved(null);
    setError(null);
  }, [open]);

  const saving = phase === "saving";

  // The app-level Escape handler closes modal state; while the save panel or
  // encryption request is active, keep that from discarding the generated
  // backup.
  useEffect(() => {
    if (!saving) return;
    const blockEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", blockEscape, true);
    return () => window.removeEventListener("keydown", blockEscape, true);
  }, [saving]);

  const canClose = () => {
    if (saving) return;
    onClose();
  };

  const saveGenerated = useCallback(async (result: AccountExportResult) => {
    setPhase("saving");
    setError(null);
    try {
      const file = await saveAccountsFile(result.fileName, result.content);
      if (!file) {
        setPhase("cancelled");
        return;
      }
      setSaved(file);
      setPhase("done");
    } catch (err) {
      setError(describeError(err));
      setPhase("cancelled");
    }
  }, []);

  const submit = async () => {
    if (saving) return;
    if (password.length < BMAIL_MIN_PASSWORD) {
      setError(i18n.t("accounts.export.passwordTooShort", { count: BMAIL_MIN_PASSWORD }));
      return;
    }
    if (password !== confirmation) {
      setError(i18n.t("accounts.export.mismatch"));
      return;
    }

    setError(null);
    setPhase("saving");
    let result: AccountExportResult;
    try {
      result = await api.exportAccounts(password);
    } catch (err) {
      setPhase("form");
      setError(describeError(err));
      return;
    }

    setGenerated(result);
    // Do not keep the plaintext password in React state once encryption is
    // done. The encrypted payload is what the retry path needs.
    setPassword("");
    setConfirmation("");
    await saveGenerated(result);
  };

  if (!open) return null;

  const warnings = generated?.warnings ?? [];

  return (
    <div
      className="modal-overlay transfer-overlay"
      ref={overlayRef}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) canClose();
      }}
    >
      <div
        className="modal transfer accounts-export"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-accounts-title"
        onKeyDown={(event) => {
          if (event.key === "Escape" && saving) event.stopPropagation();
        }}
      >
        <header className="modal-header">
          <div className="modal-title">
            <span className="transfer-mark export">
              <LockIcon size={17} />
            </span>
            <h2 id="export-accounts-title">{t("accounts.export.title")}</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={canClose}
            title={t("common.close")}
            disabled={saving}
          >
            <CloseIcon size={18} />
          </button>
        </header>

        {phase === "form" ? (
          <>
            <p className="transfer-lede">
              <Trans
                i18nKey="accounts.export.lede"
                count={accountCount}
                components={{ strong: <strong /> }}
              />
            </p>

            <div className="transfer-fields">
              <label className="field">
                <span>{t("accounts.export.password")}</span>
                <span className="field-input">
                  <input
                    type={showPassword ? "text" : "password"}
                    autoFocus
                    maxLength={BMAIL_MAX_PASSWORD}
                    placeholder={t("accounts.export.passwordPlaceholder", {
                      count: BMAIL_MIN_PASSWORD,
                    })}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void submit();
                    }}
                    autoComplete="new-password"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className="field-eye"
                    onClick={() => setShowPassword((value) => !value)}
                    title={t(showPassword ? "accounts.password.hide" : "accounts.password.show")}
                    tabIndex={-1}
                  >
                    {showPassword ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
                  </button>
                </span>
              </label>

              <label className="field">
                <span>{t("accounts.export.confirmPassword")}</span>
                <input
                  type="password"
                  maxLength={BMAIL_MAX_PASSWORD}
                  placeholder={t("accounts.export.confirmPlaceholder")}
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void submit();
                  }}
                  autoComplete="new-password"
                  spellCheck={false}
                />
              </label>
            </div>

            <p className="transfer-hint">{t("accounts.export.hint")}</p>

            {error && <div className="form-error">{error}</div>}

            <footer className="modal-footer">
              <span className="privacy-note"></span>
              <div className="modal-buttons">
                <button type="button" className="secondary" onClick={canClose}>
                  {t("common.cancel")}
                </button>
                <button type="button" className="primary" onClick={() => void submit()}>
                  {t("accounts.export.submit")}
                </button>
              </div>
            </footer>
          </>
        ) : null}

        {phase === "saving" ? (
          <div className="transfer-state">
            <span className="spinner transfer-spinner" />
            <h3>{t("accounts.export.encrypting")}</h3>
            <p>{t("accounts.export.encryptingHint")}</p>
          </div>
        ) : null}

        {phase === "cancelled" ? (
          <>
            <div className="transfer-state">
              <span className="transfer-state-icon neutral">
                <FileIcon size={22} />
              </span>
              <h3>
                {t(error ? "accounts.export.saveFailed" : "accounts.export.saveCancelled")}
              </h3>
              <p>{error ?? t("accounts.export.notWritten")}</p>
            </div>
            {warnings.length ? <TransferWarnings warnings={warnings} /> : null}
            <footer className="modal-footer">
              <span className="privacy-note" />
              <div className="modal-buttons">
                <button type="button" className="secondary" onClick={canClose}>
                  {t("common.close")}
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!generated}
                  onClick={() => generated && void saveGenerated(generated)}
                >
                  {t("accounts.export.saveAgain")}
                </button>
              </div>
            </footer>
          </>
        ) : null}

        {phase === "done" && saved ? (
          <>
            <div className="transfer-state">
              <span className="transfer-state-icon done">
                <CheckIcon size={22} />
              </span>
              <h3>
                {t("accounts.export.done", {
                  count: generated?.accountCount ?? accountCount,
                })}
              </h3>
              <p>{t("accounts.export.doneHint")}</p>
            </div>

            <div className="transfer-file">
              <span className="transfer-file-icon">
                <FileIcon size={18} />
              </span>
              <div className="transfer-file-copy">
                <strong>{saved.name}</strong>
                {saved.path ? <small>{saved.path}</small> : null}
              </div>
              <span className="transfer-file-size">{formatBytes(saved.size)}</span>
            </div>

            {warnings.length ? <TransferWarnings warnings={warnings} /> : null}

            <footer className="modal-footer">
              <span className="privacy-note">{t("accounts.export.keepSafe")}</span>
              <div className="modal-buttons">
                <button type="button" className="primary" onClick={canClose} autoFocus>
                  {t("common.done")}
                </button>
              </div>
            </footer>
          </>
        ) : null}
      </div>
    </div>
  );
}

function TransferWarnings({ warnings }: { warnings: Notice[] }) {
  return (
    <div className="transfer-warnings">
      {warnings.map((warning, index) => (
        <div className="transfer-warning" key={`${warning.code}-${index}`}>
          <AlertIcon size={15} />
          <span>{noticeText(warning)}</span>
        </div>
      ))}
    </div>
  );
}
