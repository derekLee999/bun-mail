import { useEffect, useState } from "react";
import type { Account, ProviderId } from "@shared/types";
import { PROVIDER_ORDER, PROVIDERS, detectProvider } from "@shared/providers";
import { api } from "../api.ts";
import { fileToAvatarDataUrl } from "../lib/avatar.ts";
import { pickImageFile } from "../lib/picker.ts";
import appIcon from "../assets/app-icon.png";
import { initialsFor } from "../lib/format.ts";
import ProviderIcon from "./ProviderIcon.tsx";
import {
  ArrowUpRightIcon,
  CameraIcon,
  CloseIcon,
  EyeIcon,
  EyeOffIcon,
  LockIcon,
  UserIcon,
} from "./Icons.tsx";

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
  const [senderName, setSenderName] = useState("");
  const [avatar, setAvatar] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPassword("");
    setError(null);
    setBusy(false);
    setShowPassword(false);
    setAvatarBusy(false);
  }, [open]);

  if (!open) return null;

  const preset = PROVIDERS[provider];
  const emailPlaceholder =
    provider === "gmail" ? "you@gmail.com" : provider === "qq" ? "you@qq.com" : "you@163.com";
  const personForPreview = {
    name: displayName.trim() || email.split("@")[0] || "",
    address: email.trim(),
  };
  const previewInitials =
    displayName.trim() || email.trim() ? initialsFor(personForPreview) : "";

  const handleEmail = (value: string) => {
    setEmail(value);
    const detected = detectProvider(value.trim());
    if (detected) setProvider(detected);
  };

  const chooseAvatar = async () => {
    if (avatarBusy) return;
    setAvatarBusy(true);
    setError(null);
    try {
      const file = await pickImageFile();
      if (file) setAvatar(await fileToAvatarDataUrl(file));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAvatarBusy(false);
    }
  };

  const openGuide = (url: string) => {
    void api.openExternal(url).catch((err) => {
      setError(err instanceof Error ? err.message : String(err));
    });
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
        senderName: senderName.trim() || undefined,
        avatar: avatar || undefined,
      });
      onAdded(account);
      setEmail("");
      setPassword("");
      setDisplayName("");
      setSenderName("");
      setAvatar("");
      onClose();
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
      <div
        className="modal add-account"
        role="dialog"
        aria-modal="true"
        aria-label="添加邮箱账号"
      >
        <form
          className="add-account-main"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void submit();
          }}
        >
          <header className="modal-header">
            <div className="modal-title">
              <span className="add-account-mark app-mark">
                <img src={appIcon} alt="" draggable={false} />
              </span>
              <div className="modal-title-text">
                <h2>添加邮箱账号</h2>
                <p>选择服务商，使用授权码安全连接</p>
              </div>
            </div>
            <button type="button" className="icon-button" onClick={onClose} title="关闭">
              <CloseIcon size={18} />
            </button>
          </header>

          <div className="provider-cards" role="group" aria-label="邮箱服务商">
            {PROVIDER_ORDER.map((id) => {
              const item = PROVIDERS[id];
              return (
                <button
                  type="button"
                  key={id}
                  className={`provider-card ${provider === id ? "active" : ""}`}
                  aria-pressed={provider === id}
                  onClick={() => setProvider(id)}
                >
                  <span className="provider-icon-wrap">
                    <ProviderIcon provider={id} size={38} />
                  </span>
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
                placeholder={emailPlaceholder}
                value={email}
                onChange={(event) => handleEmail(event.target.value)}
                autoComplete="username"
                spellCheck={false}
              />
            </label>

            <div className="field">
              <label htmlFor="add-account-password">{preset.authLabel}</label>
              <span className="password-input">
                <input
                  id="add-account-password"
                  type={showPassword ? "text" : "password"}
                  placeholder={provider === "gmail" ? "16 位应用专用密码" : "邮箱授权码"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="current-password"
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="field-eye"
                  aria-label={showPassword ? "隐藏授权码" : "显示授权码"}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((value) => !value)}
                >
                  {showPassword ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
                </button>
              </span>
            </div>

            <div className="name-fields">
              <div className="field-row">
                <label className="field">
                  <span>
                    显示名称 <em className="field-optional">可选</em>
                  </span>
                  <input
                    type="text"
                    maxLength={60}
                    placeholder="例如：工作邮箱"
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                  />
                </label>

                <label className="field">
                  <span>
                    发件人名称 <em className="field-optional">可选</em>
                  </span>
                  <input
                    type="text"
                    maxLength={60}
                    placeholder="默认同显示名称"
                    value={senderName}
                    onChange={(event) => setSenderName(event.target.value)}
                  />
                </label>
              </div>
              <p className="field-hint">
                发件人名称只在写邮件时显示给收件人；留空则使用显示名称。
              </p>
            </div>

            <div className="avatar-field">
              <span className="field-label">
                头像 <em className="field-optional">可选</em>
              </span>
              <div className="avatar-picker">
                <button
                  type="button"
                  className="avatar-picker-button"
                  onClick={() => void chooseAvatar()}
                  aria-label={avatar ? "更换头像" : "选择头像"}
                  disabled={avatarBusy}
                >
                  {avatar ? (
                    <img src={avatar} alt="" draggable={false} />
                  ) : (
                    <span
                      className="avatar-picker-fallback"
                      style={{
                        background: `linear-gradient(145deg, ${preset.color}cc, ${preset.color})`,
                      }}
                    >
                      {previewInitials || <UserIcon size={23} />}
                    </span>
                  )}
                  <span className="avatar-picker-badge">
                    {avatarBusy ? <span className="spinner" /> : <CameraIcon size={12} />}
                  </span>
                </button>
                <div className="avatar-picker-copy">
                  <div className="avatar-picker-actions">
                    <button
                      type="button"
                      className="avatar-picker-link"
                      onClick={() => void chooseAvatar()}
                      disabled={avatarBusy}
                    >
                      {avatar ? "更换图片" : "选择图片"}
                    </button>
                    {avatar && (
                      <button
                        type="button"
                        className="avatar-picker-link muted"
                        onClick={() => setAvatar("")}
                        disabled={avatarBusy}
                      >
                        移除
                      </button>
                    )}
                  </div>
                  <span className="avatar-picker-hint">
                    支持 PNG、JPEG、GIF、WebP，方形照片效果最好
                  </span>
                </div>
              </div>
            </div>
          </div>

          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}

          <div className="add-account-server">
            IMAP {preset.host} · SMTP {preset.smtpHost}
          </div>

          <footer className="modal-footer">
            <span className="privacy-note">密码只保存在 macOS 钥匙串，不写入数据库。</span>
            <div className="modal-buttons">
              <button type="button" className="secondary" onClick={onClose} disabled={busy}>
                取消
              </button>
              <button type="submit" className="primary" disabled={busy}>
                {busy ? <span className="spinner" /> : null}
                {busy ? "正在连接…" : "测试并添加"}
              </button>
            </div>
          </footer>
        </form>

        <aside className="add-account-guide" aria-label={`${preset.name} 授权码指引`}>
          <div className="guide-provider">
            <span className="guide-provider-icon">
              <ProviderIcon provider={provider} size={30} />
            </span>
            <div className="guide-provider-text">
              <strong>{preset.name}</strong>
              <span>{preset.authHint}</span>
            </div>
          </div>

          <div className="guide-heading">
            <h3>如何获取{preset.authLabel}？</h3>
            <p>在浏览器中完成下面的步骤，再回来粘贴。</p>
          </div>

          <ol className="guide-steps">
            {preset.steps.map((step, index) => (
              <li key={step.url}>
                <span className="guide-step-index">{index + 1}</span>
                <div className="guide-step-body">
                  <p>{step.text}</p>
                  <button
                    type="button"
                    className="guide-link"
                    onClick={() => openGuide(step.url)}
                  >
                    {step.action}
                    <ArrowUpRightIcon size={13} />
                  </button>
                </div>
              </li>
            ))}
          </ol>

          <p className="guide-note">{preset.help}</p>

          <div className="guide-tip">
            <span className="guide-tip-icon">
              <LockIcon size={14} />
            </span>
            <div className="guide-tip-copy">
              <strong>随时可以撤销</strong>
              <span>授权码不是登录密码，可在邮箱网页端单独停用，泄漏风险更小。</span>
            </div>
          </div>

          <div className="guide-security">
            <LockIcon size={13} />
            <span>授权码只保存在 macOS 钥匙串</span>
          </div>
        </aside>
      </div>
    </div>
  );
}