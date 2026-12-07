import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Account,
  CreateAccountInput,
  MicrosoftOAuthConfig,
  ProviderId,
  ServerSecurity,
} from "@shared/types";
import {
  PROVIDER_ORDER,
  PROVIDERS,
  defaultImapPort,
  defaultSmtpPort,
  detectProvider,
} from "@shared/providers";
import { api } from "../api.ts";
import { copyText } from "../lib/clipboard.ts";
import { fileToAvatarDataUrl } from "../lib/avatar.ts";
import { useModalFocus } from "../lib/modal-focus.ts";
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
  /** Opens Settings so the user can configure the Microsoft client ID. */
  onOpenSettings?: () => void;
}

const EMAIL_PLACEHOLDERS: Record<ProviderId, string> = {
  gmail: "you@gmail.com",
  outlook: "",
  icloud: "you@icloud.com",
  qq: "you@qq.com",
  "163": "you@163.com",
  imap: "you@example.com",
};

const PASSWORD_PLACEHOLDERS: Record<ProviderId, string> = {
  gmail: "16 位应用专用密码",
  outlook: "",
  icloud: "xxxx-xxxx-xxxx-xxxx",
  qq: "邮箱授权码",
  "163": "邮箱授权码",
  imap: "邮箱密码或授权码",
};

const SECURITY_OPTIONS: Array<{ value: ServerSecurity; label: string }> = [
  { value: "tls", label: "TLS" },
  { value: "starttls", label: "STARTTLS" },
  { value: "none", label: "不加密" },
];

interface OAuthFlowState {
  flowId: string;
  userCode: string;
  verificationUri: string;
}

export default function AddAccountModal({
  open,
  onClose,
  onAdded,
  onOpenSettings,
}: AddAccountModalProps) {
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
  const [copied, setCopied] = useState(false);

  // Custom IMAP fields. Defaults mirror the two common port conventions.
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState("993");
  const [imapSecurity, setImapSecurity] = useState<ServerSecurity>("tls");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpSecurity, setSmtpSecurity] = useState<ServerSecurity>("starttls");
  const [customUser, setCustomUser] = useState("");

  // Microsoft device-code sign-in.
  const [oauthConfig, setOauthConfig] = useState<MicrosoftOAuthConfig | null>(null);
  const [oauthFlow, setOauthFlow] = useState<OAuthFlowState | null>(null);
  const [oauthBusy, setOauthBusy] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollToken = useRef(0);
  const openRef = useRef(open);
  const overlayRef = useRef<HTMLDivElement>(null);

  const preset = PROVIDERS[provider];
  const isOauth = preset.auth === "oauth";
  const isCustom = preset.auth === "custom";

  openRef.current = open;
  useModalFocus(overlayRef, open);

  const stopPolling = useCallback(() => {
    pollToken.current += 1;
    if (pollTimer.current) {
      clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  useEffect(() => {
    if (!open) {
      stopPolling();
      return;
    }
    setPassword("");
    setError(null);
    setBusy(false);
    setShowPassword(false);
    setAvatarBusy(false);
    setOauthFlow(null);
    setOauthBusy(false);
    setCopied(false);
    stopPolling();
    let cancelled = false;
    setOauthConfig(null);
    void api
      .microsoftOAuth()
      .then((config) => {
        if (!cancelled) setOauthConfig(config);
      })
      .catch(() => {
        if (!cancelled) setOauthConfig({ configured: false, clientId: "" });
      });
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [open, stopPolling]);

  useEffect(() => {
    setError(null);
    setOauthFlow(null);
    setOauthBusy(false);
    setCopied(false);
    stopPolling();
  }, [provider, stopPolling]);

  const emailPlaceholder = EMAIL_PLACEHOLDERS[provider];
  const personForPreview = {
    name: displayName.trim() || email.split("@")[0] || "",
    address: email.trim(),
  };
  const previewInitials =
    displayName.trim() || email.trim() ? initialsFor(personForPreview) : "";
  const oauthConfigured = Boolean(oauthConfig?.configured);

  const handleEmail = (value: string) => {
    setEmail(value);
    const detected = detectProvider(value.trim());
    if (detected && detected !== provider) setProvider(detected);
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

  const finishOAuth = useCallback(
    (account: Account) => {
      stopPolling();
      setOauthFlow(null);
      setOauthBusy(false);
      setBusy(false);
      setEmail("");
      setPassword("");
      setDisplayName("");
      setSenderName("");
      setAvatar("");
      onAdded(account);
      onClose();
    },
    [onAdded, onClose, stopPolling],
  );

  const beginPolling = useCallback(
    (flowId: string, intervalSeconds: number) => {
      stopPolling();
      // stopPolling() already bumped the token; reuse it so this run is the
      // only one whose callbacks are allowed to touch state.
      const token = pollToken.current;
      const schedule = (seconds: number) => {
        if (pollTimer.current) clearTimeout(pollTimer.current);
        pollTimer.current = setTimeout(
          () => {
            if (!openRef.current || token !== pollToken.current) return;
            void api
              .pollMicrosoftLogin(flowId)
              .then((result) => {
                if (!openRef.current || token !== pollToken.current) return;
                if (result.status === "connected" && result.account) {
                  finishOAuth(result.account);
                  return;
                }
                schedule(result.retryAfter ?? 4);
              })
              .catch((err) => {
                if (!openRef.current || token !== pollToken.current) return;
                stopPolling();
                setOauthFlow(null);
                setOauthBusy(false);
                setError(err instanceof Error ? err.message : String(err));
              });
          },
          Math.max(2, seconds) * 1_000,
        );
      };
      schedule(intervalSeconds);
    },
    [finishOAuth, stopPolling],
  );

  if (!open) return null;

  const startMicrosoftLogin = async () => {
    if (!oauthConfigured) {
      setError("尚未配置 Microsoft 登录，请先在 设置 → 账户登录 中填写 client ID");
      return;
    }
    setOauthBusy(true);
    setError(null);
    setCopied(false);
    try {
      const flow = await api.startMicrosoftLogin({
        displayName: displayName.trim() || undefined,
        senderName: senderName.trim() || undefined,
        avatar: avatar || undefined,
      });
      setOauthFlow({
        flowId: flow.flowId,
        userCode: flow.userCode,
        verificationUri: flow.verificationUri,
      });
      // Best effort: put the one-time code on the clipboard so the user can
      // paste it into Microsoft's page instead of retyping.
      if (await copyText(flow.userCode)) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 4_000);
      }
      void api.openExternal(flow.verificationUri).catch(() => {});
      beginPolling(flow.flowId, flow.interval);
    } catch (err) {
      setOauthBusy(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const cancelOauth = () => {
    stopPolling();
    setOauthFlow(null);
    setOauthBusy(false);
    setError(null);
  };

  const submit = async () => {
    if (isOauth) {
      if (oauthFlow) return;
      await startMicrosoftLogin();
      return;
    }
    if (!email.trim() || !password) {
      setError("请填写邮箱和密码/授权码");
      return;
    }
    const input: CreateAccountInput = {
      email: email.trim(),
      password,
      provider,
      displayName: displayName.trim() || undefined,
      senderName: senderName.trim() || undefined,
      avatar: avatar || undefined,
    };
    if (isCustom) {
      const parsePort = (value: string, label: string): number => {
        const port = Number(value.trim());
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error(`${label}请填 1–65535 之间的数字`);
        }
        return port;
      };
      if (!imapHost.trim()) {
        setError("请填写收信服务器");
        return;
      }
      if (!smtpHost.trim()) {
        setError("请填写发信服务器");
        return;
      }
      try {
        input.servers = {
          imapHost: imapHost.trim(),
          imapPort: parsePort(imapPort, "收信端口"),
          imapSecurity,
          smtpHost: smtpHost.trim(),
          smtpPort: parsePort(smtpPort, "发信端口"),
          smtpSecurity,
          username: customUser.trim() || undefined,
        };
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      const account = await api.createAccount(input);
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

  const changeImapSecurity = (security: ServerSecurity) => {
    setImapSecurity(security);
    setImapPort(String(defaultImapPort(security)));
  };

  const changeSmtpSecurity = (security: ServerSecurity) => {
    setSmtpSecurity(security);
    setSmtpPort(String(defaultSmtpPort(security)));
  };

  const suggestSmtpHost = () => {
    if (smtpHost.trim() || !imapHost.trim()) return;
    const guess = imapHost.trim().replace(/^imap\./i, "smtp.");
    if (guess !== imapHost.trim()) setSmtpHost(guess);
  };

  const copyUserCode = async () => {
    if (!oauthFlow) return;
    if (await copyText(oauthFlow.userCode)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_800);
    }
  };

  const guideHeading = isOauth
    ? "使用 Microsoft 账号登录"
    : isCustom
      ? "填写服务器设置"
      : `如何获取「${preset.authLabel}」？`;
  const guideIntro = isOauth
    ? "点击右下角「使用 Microsoft 登录」，浏览器会打开登录页；把弹窗里生成的一次性代码粘进去即可。"
    : isCustom
      ? "参数由邮箱服务商提供，填写后会自动测试连接。"
      : "在浏览器中完成下面的步骤，再回来粘贴。";

  return (
    <div
      className="modal-overlay"
      ref={overlayRef}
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
        <header className="add-account-header">
          <div className="modal-title">
            <span className="add-account-mark app-mark">
              <img src={appIcon} alt="" draggable={false} />
            </span>
            <div className="modal-title-text">
              <h2>添加邮箱账号</h2>
              <p>选择服务商，安全连接你的邮箱</p>
            </div>
          </div>
          <button type="button" className="icon-button" onClick={onClose} title="关闭">
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="provider-picker" role="group" aria-label="邮箱服务商">
          {PROVIDER_ORDER.map((id) => {
            const item = PROVIDERS[id];
            return (
              <button
                type="button"
                key={id}
                className={`provider-tile ${provider === id ? "active" : ""}`}
                aria-pressed={provider === id}
                aria-label={item.name}
                title={item.name}
                onClick={() => setProvider(id)}
              >
                <span className="provider-tile-icon">
                  <ProviderIcon provider={id} size={id === "qq" ? 27 : 29} />
                </span>
                <span className="provider-tile-name">{item.name}</span>
              </button>
            );
          })}
        </div>

        <div className="add-account-body">
          <form
            className="add-account-main"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && !oauthBusy) void submit();
            }}
          >
            <div className="add-account-fields">
              {error && (
              <div className="form-error" role="alert">
                {error}
              </div>
            )}

            {oauthFlow ? (
              <div className="oauth-wait" role="status">
                <div className="oauth-wait-title">
                  <span className="spinner" /> 等待 Microsoft 授权…
                </div>
                <p>
                  在浏览器中打开{" "}
                  <button
                    type="button"
                    className="guide-link inline"
                    onClick={() => openGuide(oauthFlow.verificationUri)}
                  >
                    Microsoft 登录页
                    <ArrowUpRightIcon size={12} />
                  </button>
                  ，粘贴或输入下面的一次性代码，再点「允许访问」：
                </p>
                {copied ? (
                  <p className="oauth-copied-hint">代码已复制，可以直接粘贴。</p>
                ) : null}
                <div className="oauth-code">
                  <code>{oauthFlow.userCode}</code>
                  <button type="button" className="oauth-copy" onClick={() => void copyUserCode()}>
                    {copied ? "已复制" : "复制"}
                  </button>
                </div>
                <div className="oauth-wait-foot">
                  <span>授权完成后会自动继续，无需回来点按钮。</span>
                  <button type="button" className="guide-link" onClick={cancelOauth}>
                    取消登录
                  </button>
                </div>
              </div>
            ) : (
              <>
                {isOauth ? (
                  oauthConfigured ? (
                    <div className="oauth-intro">
                      <span className="oauth-intro-mark">
                        <LockIcon size={17} />
                      </span>
                      <div>
                        <strong>通过 Microsoft 登录</strong>
                        <p>
                          支持 Outlook、Hotmail 和 Microsoft 365 邮箱。点击后会生成一次性代码并打开
                          Microsoft 登录页，授权完成后这里会自动完成添加，不需要输入密码。
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="oauth-setup" role="note">
                      <strong>还需要配置 Microsoft 登录</strong>
                      <p>
                        Outlook 使用 Microsoft OAuth。请先在 Azure 门户注册一个「公共客户端」
                        应用，然后把应用程序(客户端) ID 填到设置里。
                      </p>
                      {onOpenSettings && (
                        <button
                          type="button"
                          className="guide-link"
                          onClick={() => {
                            onClose();
                            onOpenSettings();
                          }}
                        >
                          打开设置
                          <ArrowUpRightIcon size={12} />
                        </button>
                      )}
                    </div>
                  )
                ) : (
                  <>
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
                          placeholder={PASSWORD_PLACEHOLDERS[provider]}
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

                    {isCustom && (
                      <div className="server-fields">
                        <div className="server-group">
                          <span className="server-group-title">
                            收信服务器 <em className="field-optional">IMAP</em>
                          </span>
                          <div className="server-row">
                            <label className="field server-host">
                              <span>服务器</span>
                              <input
                                type="text"
                                placeholder="imap.example.com"
                                value={imapHost}
                                onChange={(event) => setImapHost(event.target.value)}
                                onBlur={suggestSmtpHost}
                                spellCheck={false}
                                autoComplete="off"
                              />
                            </label>
                            <label className="field server-port">
                              <span>端口</span>
                              <input
                                type="text"
                                inputMode="numeric"
                                placeholder="993"
                                value={imapPort}
                                onChange={(event) => setImapPort(event.target.value)}
                              />
                            </label>
                            <label className="field server-security">
                              <span>加密</span>
                              <select
                                value={imapSecurity}
                                onChange={(event) =>
                                  changeImapSecurity(event.target.value as ServerSecurity)
                                }
                              >
                                {SECURITY_OPTIONS.map((option) => (
                                  <option key={option.value} value={option.value}>
                                    {option.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                        </div>

                        <div className="server-group">
                          <span className="server-group-title">
                            发信服务器 <em className="field-optional">SMTP</em>
                          </span>
                          <div className="server-row">
                            <label className="field server-host">
                              <span>服务器</span>
                              <input
                                type="text"
                                placeholder="smtp.example.com"
                                value={smtpHost}
                                onChange={(event) => setSmtpHost(event.target.value)}
                                spellCheck={false}
                                autoComplete="off"
                              />
                            </label>
                            <label className="field server-port">
                              <span>端口</span>
                              <input
                                type="text"
                                inputMode="numeric"
                                placeholder="587"
                                value={smtpPort}
                                onChange={(event) => setSmtpPort(event.target.value)}
                              />
                            </label>
                            <label className="field server-security">
                              <span>加密</span>
                              <select
                                value={smtpSecurity}
                                onChange={(event) =>
                                  changeSmtpSecurity(event.target.value as ServerSecurity)
                                }
                              >
                                {SECURITY_OPTIONS.map((option) => (
                                  <option key={option.value} value={option.value}>
                                    {option.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                        </div>

                        <label className="field">
                          <span>
                            用户名 <em className="field-optional">可选，默认使用邮箱地址</em>
                          </span>
                          <input
                            type="text"
                            placeholder={email.trim() || "you@example.com"}
                            value={customUser}
                            onChange={(event) => setCustomUser(event.target.value)}
                            spellCheck={false}
                            autoComplete="off"
                          />
                        </label>
                      </div>
                    )}
                  </>
                )}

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
              </>
            )}

            </div>

            <footer className="modal-footer">
              <span className="privacy-note">
                凭据只保存在 macOS 钥匙串，不写入数据库。
              </span>
              <div className="modal-buttons">
                <button type="button" className="secondary" onClick={onClose} disabled={busy}>
                  取消
                </button>
                <button
                  type="submit"
                  className="primary"
                  disabled={busy || oauthBusy || (isOauth && !oauthConfigured) || Boolean(oauthFlow)}
                >
                  {busy || oauthBusy ? <span className="spinner" /> : null}
                  {isOauth
                    ? oauthBusy
                      ? "正在连接…"
                      : "使用 Microsoft 登录"
                    : busy
                      ? "正在连接…"
                      : "测试并添加"}
                </button>
              </div>
            </footer>
          </form>

          <aside className="add-account-guide" aria-label={`${preset.name} 连接指引`}>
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
              <h3>{guideHeading}</h3>
              <p>{guideIntro}</p>
            </div>

            {isOauth ? (
              <ol className="guide-steps">
                <li>
                  <span className="guide-step-index">1</span>
                  <div className="guide-step-body">
                    <p>点击右下角「使用 Microsoft 登录」</p>
                  </div>
                </li>
                <li>
                  <span className="guide-step-index">2</span>
                  <div className="guide-step-body">
                    <p>在浏览器页面粘贴弹窗里显示的一次性代码</p>
                  </div>
                </li>
                <li>
                  <span className="guide-step-index">3</span>
                  <div className="guide-step-body">
                    <p>登录并点「允许访问」</p>
                  </div>
                </li>
              </ol>
            ) : preset.steps.length > 0 ? (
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
            ) : null}

            {isCustom && (
              <ul className="guide-server-tips">
                <li>
                  <strong>IMAP</strong> 993（TLS）或 143（STARTTLS）
                </li>
                <li>
                  <strong>SMTP</strong> 465（TLS）或 587（STARTTLS）
                </li>
                <li>用户名通常是完整邮箱地址</li>
              </ul>
            )}

            <p className="guide-note">{preset.help}</p>

            <div className="guide-tip">
              <span className="guide-tip-icon">
                <LockIcon size={14} />
              </span>
              <div className="guide-tip-copy">
                {isOauth ? (
                  <>
                    <strong>随时可以撤销</strong>
                    <span>登录令牌可在 Microsoft 账号的「应用和网站」中单独移除。</span>
                  </>
                ) : (
                  <>
                    <strong>随时可以撤销</strong>
                    <span>
                      {isCustom
                        ? "密码或授权码只用于连接这台服务器，可随时在服务商处修改。"
                        : provider === "icloud"
                          ? "App 专用密码可在 Apple 账号页面单独撤销，不影响 Apple 账号密码。"
                          : "授权码不是登录密码，可在邮箱网页端单独停用，泄漏风险更小。"}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="guide-security">
              <LockIcon size={13} />
              <span>{isOauth ? "登录令牌只保存在 macOS 钥匙串" : "凭据只保存在 macOS 钥匙串"}</span>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}