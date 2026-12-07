import { useEffect, useRef, useState } from "react";
import type { Account } from "@shared/types";
import { api } from "../api.ts";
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
      setError("显示名称不能为空");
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
      setError(err instanceof Error ? err.message : String(err));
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

        <div className="name-fields">
          <div className="field-row">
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

            <label className="field">
              <span>发件人名称</span>
              <input
                type="text"
                maxLength={60}
                placeholder={trimmedName || "默认使用显示名称"}
                value={senderName}
                onChange={(event) => setSenderName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void submit();
                }}
              />
            </label>
          </div>

          <p className="field-hint">
            显示名称用于账号列表和写信窗口；发件人名称只作为收件人看到的发件人。
            {trimmedSenderName
              ? "留空保存则跟随显示名称。"
              : `留空时使用显示名称「${effectiveSenderName || "显示名称"}」。`}
          </p>
        </div>

        {error && <div className="form-error">{error}</div>}

        <footer className="modal-footer">
          <span className="privacy-note"></span>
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
