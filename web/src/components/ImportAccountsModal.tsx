import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BMAIL_MAX_PASSWORD,
  type AccountImportItem,
  type AccountImportResult,
} from "@shared/bmail";
import type { Notice } from "@shared/errors.ts";
import { api } from "../api.ts";
import { i18n } from "../i18n.ts";
import { describeError, noticeText } from "../lib/errors.ts";
import { fullDate } from "../lib/format.ts";
import { useModalFocus } from "../lib/modal-focus.ts";
import { useCurrentLocale } from "../lib/useLocale.ts";
import type { PickedAccountsFile } from "../lib/accounts-file.ts";
import {
  AlertIcon,
  CheckIcon,
  CloseIcon,
  DotIcon,
  EyeIcon,
  EyeOffIcon,
  FileIcon,
  LockIcon,
} from "./Icons.tsx";

interface ImportAccountsModalProps {
  file: PickedAccountsFile | null;
  onClose: () => void;
  onImported: (result: AccountImportResult) => void;
}

type Phase = "form" | "importing" | "done";

/** i18n keys of the per-account outcome. */
const STATUS_LABELS: Record<AccountImportItem["status"], string> = {
  added: "accounts.import.status.added",
  skipped: "accounts.import.status.skipped",
  failed: "accounts.import.status.failed",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function ImportAccountsModal({
  file,
  onClose,
  onImported,
}: ImportAccountsModalProps) {
  const { t } = useTranslation();
  const locale = useCurrentLocale();
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [phase, setPhase] = useState<Phase>("form");
  const [result, setResult] = useState<AccountImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  useModalFocus(overlayRef, file !== null);

  useEffect(() => {
    if (!file) return;
    setPassword("");
    setShowPassword(false);
    setPhase("form");
    setResult(null);
    setError(null);
  }, [file]);

  // Escape belongs to the parent window handler, which would close the sheet
  // while the request is still verifying accounts. Block it during import.
  useEffect(() => {
    if (phase !== "importing") return;
    const blockEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", blockEscape, true);
    return () => window.removeEventListener("keydown", blockEscape, true);
  }, [phase]);

  const submit = async () => {
    if (!file || phase === "importing") return;
    if (!password) {
      setError(i18n.t("accounts.import.passwordRequired"));
      return;
    }

    setError(null);
    setPhase("importing");
    try {
      const imported = await api.importAccounts(file.content, password);
      setResult(imported);
      setPassword("");
      setPhase("done");
      onImported(imported);
    } catch (err) {
      setPhase("form");
      setError(describeError(err));
    }
  };

  const close = useCallback(() => {
    if (phase === "importing") return;
    onClose();
  }, [onClose, phase]);

  if (!file) return null;

  const busy = phase === "importing";

  return (
    <div
      className="modal-overlay transfer-overlay"
      ref={overlayRef}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="modal transfer accounts-import"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-accounts-title"
        onKeyDown={(event) => {
          if (event.key === "Escape" && busy) event.stopPropagation();
        }}
      >
        <header className="modal-header">
          <div className="modal-title">
            <span className="transfer-mark import">
              <FileIcon size={17} />
            </span>
            <h2 id="import-accounts-title">{t("accounts.import.title")}</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={close}
            title={t("common.close")}
            disabled={busy}
          >
            <CloseIcon size={18} />
          </button>
        </header>

        {phase === "form" ? (
          <>
            <div className="transfer-file">
              <span className="transfer-file-icon">
                <FileIcon size={18} />
              </span>
              <div className="transfer-file-copy">
                <strong>{file.name}</strong>
                <small>
                  {formatBytes(file.size)} · {t("accounts.import.fileKind")}
                </small>
              </div>
            </div>

            <p className="transfer-lede">{t("accounts.import.lede")}</p>

            <div className="transfer-fields">
              <label className="field">
                <span>{t("accounts.import.password")}</span>
                <span className="field-input">
                  <input
                    type={showPassword ? "text" : "password"}
                    autoFocus
                    maxLength={BMAIL_MAX_PASSWORD}
                    placeholder={t("accounts.import.passwordPlaceholder")}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void submit();
                    }}
                    autoComplete="current-password"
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
            </div>

            {error && <div className="form-error">{error}</div>}

            <footer className="modal-footer">
              <span className="privacy-note">
                <LockIcon size={13} /> {t("accounts.import.privacy")}
              </span>
              <div className="modal-buttons">
                <button type="button" className="secondary" onClick={close}>
                  {t("common.cancel")}
                </button>
                <button type="button" className="primary" onClick={() => void submit()}>
                  {t("accounts.import.submit")}
                </button>
              </div>
            </footer>
          </>
        ) : null}

        {phase === "importing" ? (
          <div className="transfer-state">
            <span className="spinner transfer-spinner" />
            <h3>{t("accounts.import.importing")}</h3>
            <p>{t("accounts.import.importingHint")}</p>
          </div>
        ) : null}

        {phase === "done" && result ? (
          <>
            <div className="transfer-counts" aria-label={t("accounts.import.result")}>
              <span className="count added">
                {t("accounts.import.countAdded", { count: result.added })}
              </span>
              <span className="count skipped">
                {t("accounts.import.countSkipped", { count: result.skipped })}
              </span>
              <span className="count failed">
                {t("accounts.import.countFailed", { count: result.failed })}
              </span>
            </div>

            {result.exportedAt ? (
              <p className="transfer-exported-at">
                {t("accounts.import.createdAt", {
                  date: fullDate(result.exportedAt, locale),
                })}
              </p>
            ) : null}

            {result.translate && result.translate.restored.length ? (
              <p className="transfer-translate">
                {t("accounts.import.translateRestored", {
                  providers: new Intl.ListFormat(locale, {
                    style: "long",
                    type: "conjunction",
                  }).format(result.translate.restored.map((id) => t(`translate.providers.${id}`))),
                })}
                {result.translate.active
                  ? ` ${t("accounts.import.translateActive", {
                      provider: t(`translate.providers.${result.translate.active}`),
                    })}`
                  : ""}
              </p>
            ) : null}

            {result.results.length ? (
              <div className="transfer-results">
                {result.results.map((item, index) => (
                  <ImportResultRow
                    item={item}
                    index={index}
                    key={`${item.email}-${index}-${item.status}`}
                  />
                ))}
              </div>
            ) : (
              <div className="transfer-state compact">
                <span className="transfer-state-icon neutral">
                  <FileIcon size={22} />
                </span>
                <h3>{t("accounts.import.empty")}</h3>
                <p>{t("accounts.import.emptyHint")}</p>
              </div>
            )}

            {result.failed > 0 ? (
              <div className="transfer-warnings">
                <div className="transfer-warning">
                  <AlertIcon size={15} />
                  <span>{t("accounts.import.failedNote")}</span>
                </div>
              </div>
            ) : null}

            {result.translate?.warnings.length ? (
              <div className="transfer-warnings">
                {result.translate.warnings.map((warning, index) => (
                  <div className="transfer-warning" key={`${warning.code}-${index}`}>
                    <AlertIcon size={15} />
                    <span>{noticeText(warning)}</span>
                  </div>
                ))}
              </div>
            ) : null}

            <footer className="modal-footer">
              <span className="privacy-note">
                {t("accounts.import.summary", {
                  added: result.added,
                  skipped: result.skipped,
                })}
              </span>
              <div className="modal-buttons">
                <button type="button" className="primary" onClick={close} autoFocus>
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

function ImportResultRow({ item, index }: { item: AccountImportItem; index: number }) {
  const { t } = useTranslation();
  const label = item.email || t("accounts.import.accountN", { index: index + 1 });
  return (
    <div className={`transfer-result ${item.status}`}>
      <span className="transfer-result-icon">
        {item.status === "added" ? (
          <CheckIcon size={15} />
        ) : item.status === "failed" ? (
          <AlertIcon size={15} />
        ) : (
          <DotIcon size={15} />
        )}
      </span>
      <div className="transfer-result-copy">
        <strong>{label}</strong>
        {item.displayName && item.displayName !== item.email ? (
          <span className="transfer-result-name">{item.displayName}</span>
        ) : null}
        {noticeText(item.reason) ? <small>{noticeText(item.reason)}</small> : null}
        {noticeText(item.warning) ? (
          <small className="warning">{noticeText(item.warning)}</small>
        ) : null}
      </div>
      <span className="transfer-result-label">{t(STATUS_LABELS[item.status])}</span>
    </div>
  );
}
