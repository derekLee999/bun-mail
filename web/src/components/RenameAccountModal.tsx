import { useEffect, useState } from "react";
import type { Account } from "@shared/types";
import { api } from "../api.ts";
import { CloseIcon, EditIcon } from "./Icons.tsx";

interface RenameAccountModalProps {
  account: Account;
  onClose: () => void;
  onDone: (displayName: string) => void;
}

export default function RenameAccountModal({
  account,
  onClose,
  onDone,
}: RenameAccountModalProps) {
  const [name, setName] = useState(account.displayName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setName(account.displayName);
    setError(null);
    setBusy(false);
  }, [account.id, account.displayName]);

  const submit = async () => {
    const displayName = name.trim();
    if (!displayName) {
      setError("名称不能为空");
      return;
    }
    if (displayName === account.displayName) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.setAccountDisplayName(account.id, displayName);
      onDone(displayName);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal rename" role="dialog" aria-modal="true" aria-label="修改名称">
        <header className="modal-header">
          <div className="modal-title">
            <span className="rename-mark">
              <EditIcon size={16} />
            </span>
            <h2>修改名称</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} title="关闭">
            <CloseIcon size={18} />
          </button>
        </header>

        <p className="reauth-account">{account.email}</p>

        <label className="field">
          <span>显示名称</span>
          <input
            type="text"
            autoFocus
            maxLength={60}
            placeholder="例如：工作邮箱"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void submit();
            }}
          />
        </label>

        <p className="field-hint">
          显示在左侧账号列表和写邮件窗口；收件人看到的发件人名称也会随之更新。
        </p>

        {error && <div className="form-error">{error}</div>}

        <footer className="modal-footer">
          <span className="privacy-note">只改显示名称，邮箱地址不受影响。</span>
          <div className="modal-buttons">
            <button type="button" className="secondary" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button type="button" className="primary" onClick={submit} disabled={busy}>
              {busy ? <span className="spinner" /> : null}
              {busy ? "保存中…" : "保存"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}