import { useCallback, useEffect, useRef, useState } from "react";
import {
  BMAIL_MAX_PASSWORD,
  type AccountImportItem,
  type AccountImportResult,
} from "@shared/bmail";
import { api } from "../api.ts";
import { fullDate } from "../lib/format.ts";
import { useModalFocus } from "../lib/modal-focus.ts";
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

const STATUS_LABELS: Record<AccountImportItem["status"], string> = {
  added: "已添加",
  skipped: "已跳过",
  failed: "失败",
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
      setError("请输入备份密码");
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
      setError(err instanceof Error ? err.message : String(err));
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
            <h2 id="import-accounts-title">导入账号</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={close}
            title="关闭"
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
                <small>{formatBytes(file.size)} · .bmail 加密备份</small>
              </div>
            </div>

            <p className="transfer-lede">
              Bun Mail 会逐个验证账号连接并直接添加。已经存在的邮箱会跳过；密码错误、
              授权失效或网络问题会列在导入结果里。
            </p>

            <div className="transfer-fields">
              <label className="field">
                <span>备份密码</span>
                <span className="field-input">
                  <input
                    type={showPassword ? "text" : "password"}
                    autoFocus
                    maxLength={BMAIL_MAX_PASSWORD}
                    placeholder="导出时设置的密码"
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
                    title={showPassword ? "隐藏密码" : "显示密码"}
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
                <LockIcon size={13} /> 密码只用于解密，不会被保存。
              </span>
              <div className="modal-buttons">
                <button type="button" className="secondary" onClick={close}>
                  取消
                </button>
                <button type="button" className="primary" onClick={() => void submit()}>
                  导入账号
                </button>
              </div>
            </footer>
          </>
        ) : null}

        {phase === "importing" ? (
          <div className="transfer-state">
            <span className="spinner transfer-spinner" />
            <h3>正在验证并导入账号</h3>
            <p>每个账号都会先测试 IMAP 连接，可能需要一点时间。请保持窗口打开。</p>
          </div>
        ) : null}

        {phase === "done" && result ? (
          <>
            <div className="transfer-counts" aria-label="导入结果">
              <span className="count added">已添加 {result.added}</span>
              <span className="count skipped">已跳过 {result.skipped}</span>
              <span className="count failed">失败 {result.failed}</span>
            </div>

            {result.exportedAt ? (
              <p className="transfer-exported-at">
                备份创建于 {fullDate(result.exportedAt)}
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
                <h3>备份里没有账号</h3>
                <p>这个 .bmail 文件没有包含可导入的账号。</p>
              </div>
            )}

            {result.failed > 0 ? (
              <div className="transfer-warnings">
                <div className="transfer-warning">
                  <AlertIcon size={15} />
                  <span>
                    失败的账号没有被写入，已有的账号不受影响。修正密码或网络问题后，可以重新导入同一份备份。
                  </span>
                </div>
              </div>
            ) : null}

            <footer className="modal-footer">
              <span className="privacy-note">
                新增 {result.added} 个账号，跳过 {result.skipped} 个。
              </span>
              <div className="modal-buttons">
                <button type="button" className="primary" onClick={close} autoFocus>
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

function ImportResultRow({ item, index }: { item: AccountImportItem; index: number }) {
  const label = item.email || `第 ${index + 1} 个账号`;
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
        {item.reason ? <small>{item.reason}</small> : null}
        {item.warning ? <small className="warning">{item.warning}</small> : null}
      </div>
      <span className="transfer-result-label">{STATUS_LABELS[item.status]}</span>
    </div>
  );
}
