import { useCallback, useEffect, useRef, useState } from "react";
import {
  BMAIL_MAX_PASSWORD,
  BMAIL_MIN_PASSWORD,
  type AccountExportResult,
} from "@shared/bmail";
import { api } from "../api.ts";
import { saveAccountsFile, type SavedAccountsFile } from "../lib/accounts-file.ts";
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
      setError(err instanceof Error ? err.message : String(err));
      setPhase("cancelled");
    }
  }, []);

  const submit = async () => {
    if (saving) return;
    if (password.length < BMAIL_MIN_PASSWORD) {
      setError(`加密密码至少需要 ${BMAIL_MIN_PASSWORD} 个字符`);
      return;
    }
    if (password !== confirmation) {
      setError("两次输入的密码不一致");
      return;
    }

    setError(null);
    setPhase("saving");
    let result: AccountExportResult;
    try {
      result = await api.exportAccounts(password);
    } catch (err) {
      setPhase("form");
      setError(err instanceof Error ? err.message : String(err));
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
            <h2 id="export-accounts-title">加密导出账号</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={canClose}
            title="关闭"
            disabled={saving}
          >
            <CloseIcon size={18} />
          </button>
        </header>

        {phase === "form" ? (
          <>
            <p className="transfer-lede">
              把当前 {accountCount} 个账号打包成 Bun Mail 自己的
              <strong>.bmail</strong> 备份文件，包含登录凭据、显示名称、头像和自定义服务器设置。
            </p>

            <div className="transfer-fields">
              <label className="field">
                <span>加密密码</span>
                <span className="field-input">
                  <input
                    type={showPassword ? "text" : "password"}
                    autoFocus
                    maxLength={BMAIL_MAX_PASSWORD}
                    placeholder={`至少 ${BMAIL_MIN_PASSWORD} 个字符`}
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
                    title={showPassword ? "隐藏密码" : "显示密码"}
                    tabIndex={-1}
                  >
                    {showPassword ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
                  </button>
                </span>
              </label>

              <label className="field">
                <span>确认密码</span>
                <input
                  type="password"
                  maxLength={BMAIL_MAX_PASSWORD}
                  placeholder="再输入一次"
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

            <p className="transfer-hint">密码无法找回，请保存在安全的地方，导入时需要用到。</p>

            {error && <div className="form-error">{error}</div>}

            <footer className="modal-footer">
              <span className="privacy-note"></span>
              <div className="modal-buttons">
                <button type="button" className="secondary" onClick={canClose}>
                  取消
                </button>
                <button type="button" className="primary" onClick={() => void submit()}>
                  导出并选择位置
                </button>
              </div>
            </footer>
          </>
        ) : null}

        {phase === "saving" ? (
          <div className="transfer-state">
            <span className="spinner transfer-spinner" />
            <h3>正在加密账号备份</h3>
            <p>加密完成后会打开系统保存面板。</p>
          </div>
        ) : null}

        {phase === "cancelled" ? (
          <>
            <div className="transfer-state">
              <span className="transfer-state-icon neutral">
                <FileIcon size={22} />
              </span>
              <h3>{error ? "保存失败" : "已取消保存"}</h3>
              <p>
                {error ??
                  "账号备份已经生成，但还没有写入文件。你可以重新选择保存位置，或关闭后重试。"}
              </p>
            </div>
            {warnings.length ? <TransferWarnings warnings={warnings} /> : null}
            <footer className="modal-footer">
              <span className="privacy-note" />
              <div className="modal-buttons">
                <button type="button" className="secondary" onClick={canClose}>
                  关闭
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!generated}
                  onClick={() => generated && void saveGenerated(generated)}
                >
                  重新保存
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
              <h3>已导出 {generated?.accountCount ?? accountCount} 个账号</h3>
              <p>账号备份文件已保存。</p>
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
              <span className="privacy-note">请把文件保存在安全的位置。</span>
              <div className="modal-buttons">
                <button type="button" className="primary" onClick={canClose} autoFocus>
                  完成
                </button>
              </div>
            </footer>
          </>
        ) : null}
      </div>
    </div>
  );
}

function TransferWarnings({ warnings }: { warnings: string[] }) {
  return (
    <div className="transfer-warnings">
      {warnings.map((warning) => (
        <div className="transfer-warning" key={warning}>
          <AlertIcon size={15} />
          <span>{warning}</span>
        </div>
      ))}
    </div>
  );
}
