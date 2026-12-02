import { useEffect, useState } from "react";
import type { Account } from "@shared/types";
import { PROVIDERS } from "@shared/providers";
import { api } from "../api.ts";
import { CloseIcon, MailIcon } from "./Icons.tsx";

interface ReauthModalProps {
  account: Account;
  onClose: () => void;
  onDone: () => void;
}

export default function ReauthModal({ account, onClose, onDone }: ReauthModalProps) {
  const preset = PROVIDERS[account.provider];
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPassword("");
    setError(null);
    setBusy(false);
  }, [account.id]);

  const submit = async () => {
    if (!password) {
      setError("请输入新的授权码或应用专用密码");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.setPassword(account.id, password);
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
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal reauth">
        <header className="modal-header">
          <div className="modal-title">
            <MailIcon size={18} />
            <h2>更新授权码</h2>
          </div>
          <button className="icon-button" onClick={onClose} title="关闭">
            <CloseIcon size={18} />
          </button>
        </header>

        <p className="reauth-account">
          {account.displayName} · <span>{account.email}</span>
        </p>

        <label className="field">
          <span>{preset.authLabel}</span>
          <input
            type="password"
            autoFocus
            placeholder={account.provider === "gmail" ? "16 位应用专用密码" : "新的邮箱授权码"}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void submit();
            }}
          />
        </label>

        <div className="provider-help">
          <strong>{preset.name} · {preset.authLabel}</strong>
          <p>{preset.help}</p>
          <p>更新后会自动重新连接，本地缓存的邮件不会删除。</p>
        </div>

        {error && <div className="form-error">{error}</div>}

        <footer className="modal-footer">
          <span className="privacy-note">凭据保存在 macOS 钥匙串。</span>
          <div className="modal-buttons">
            <button className="secondary" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button className="primary" onClick={submit} disabled={busy}>
              {busy ? <span className="spinner" /> : null}
              {busy ? "正在验证…" : "保存并重连"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
