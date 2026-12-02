import { useEffect, useState } from "react";
import type { Account, ProviderId } from "@shared/types";
import { PROVIDER_ORDER, PROVIDERS, detectProvider } from "@shared/providers";
import { api } from "../api.ts";
import { CloseIcon, MailIcon } from "./Icons.tsx";

interface AddAccountModalProps {
  open: boolean;
  onClose: () => void;
  onAdded: (account: Account) => void;
}

export default function AddAccountModal({ open, onClose, onAdded }: AddAccountModalProps) {
  const [provider, setProvider] = useState<ProviderId>("gmail");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPassword("");
    setError(null);
    setBusy(false);
  }, [open]);

  if (!open) return null;

  const preset = PROVIDERS[provider];

  const handleEmail = (value: string) => {
    setEmail(value);
    const detected = detectProvider(value.trim());
    if (detected) setProvider(detected);
  };

  const submit = async () => {
    if (!email.trim() || !password) {
      setError("请填写邮箱和密码/授权码");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const account = await api.createAccount({
        email: email.trim(),
        password,
        provider,
        displayName: displayName.trim() || undefined,
      });
      onAdded(account);
      setEmail("");
      setPassword("");
      setDisplayName("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-overlay" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div className="modal add-account">
        <header className="modal-header">
          <div className="modal-title">
            <MailIcon size={18} />
            <h2>添加邮箱账号</h2>
          </div>
          <button className="icon-button" onClick={onClose} title="关闭">
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="provider-cards">
          {PROVIDER_ORDER.map((id) => {
            const item = PROVIDERS[id];
            return (
              <button
                key={id}
                className={`provider-card ${provider === id ? "active" : ""}`}
                onClick={() => setProvider(id)}
              >
                <span className="provider-dot" style={{ background: item.color }} />
                <span className="provider-name">{item.name}</span>
                <span className="provider-host">{item.host}</span>
              </button>
            );
          })}
        </div>

        <div className="form-grid">
          <label className="field">
            <span>邮箱地址</span>
            <input
              type="email"
              autoFocus
              placeholder="you@gmail.com"
              value={email}
              onChange={(event) => handleEmail(event.target.value)}
              autoComplete="username"
            />
          </label>

          <label className="field">
            <span>{preset.authLabel}</span>
            <input
              type="password"
              placeholder={provider === "gmail" ? "16 位应用专用密码" : "邮箱授权码"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
          </label>

          <label className="field">
            <span>显示名称（可选）</span>
            <input
              type="text"
              placeholder="例如：工作邮箱"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </label>
        </div>

        <div className="provider-help">
          <strong>{preset.name} · {preset.authLabel}</strong>
          <p>{preset.help}</p>
        </div>

        {error && <div className="form-error">{error}</div>}

        <footer className="modal-footer">
          <span className="privacy-note">密码只保存在 macOS 钥匙串，不写入数据库。</span>
          <div className="modal-buttons">
            <button className="secondary" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button className="primary" onClick={submit} disabled={busy}>
              {busy ? <span className="spinner" /> : null}
              {busy ? "正在连接…" : "测试并添加"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}