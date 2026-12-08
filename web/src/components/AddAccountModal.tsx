import { useCallback, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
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
import { i18n } from "../i18n.ts";
import { copyText } from "../lib/clipboard.ts";
import { describeError } from "../lib/errors.ts";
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

/** i18n keys of the password field's hints; Outlook has none. */
const PASSWORD_PLACEHOLDERS: Record<ProviderId, string> = {
  gmail: "accounts.add.password.gmail",
  outlook: "",
  icloud: "xxxx-xxxx-xxxx-xxxx",
  qq: "accounts.add.password.qq",
  "163": "accounts.add.password.163",
  imap: "accounts.add.password.imap",
};

const SECURITY_OPTIONS: Array<{ value: ServerSecurity; label?: string; labelKey?: string }> = [
  { value: "tls", label: "TLS" },
  { value: "starttls", label: "STARTTLS" },
  { value: "none", labelKey: "accounts.add.security.none" },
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
  const { t } = useTranslation();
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
      setError(describeError(err));
    } finally {
      setAvatarBusy(false);
    }
  };

  const openGuide = (url: string) => {
    void api.openExternal(url).catch((err) => {
      setError(describeError(err));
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
                setError(describeError(err));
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
      setError(i18n.t("accounts.add.microsoft.notConfigured"));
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
      setError(describeError(err));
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
      setError(i18n.t("accounts.add.missingCredentials"));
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
      const parsePort = (value: string, fieldKey: string): number => {
        const port = Number(value.trim());
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error(i18n.t("accounts.add.portInvalid", { field: i18n.t(fieldKey) }));
        }
        return port;
      };
      if (!imapHost.trim()) {
        setError(i18n.t("accounts.add.imapHostMissing"));
        return;
      }
      if (!smtpHost.trim()) {
        setError(i18n.t("accounts.add.smtpHostMissing"));
        return;
      }
      try {
        input.servers = {
          imapHost: imapHost.trim(),
          imapPort: parsePort(imapPort, "providers.fields.imapPort"),
          imapSecurity,
          smtpHost: smtpHost.trim(),
          smtpPort: parsePort(smtpPort, "providers.fields.smtpPort"),
          smtpSecurity,
          username: customUser.trim() || undefined,
        };
      } catch (err) {
        setError(describeError(err));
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
      setError(describeError(err));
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
    ? t("accounts.add.guide.oauthTitle")
    : isCustom
      ? t("accounts.add.guide.customTitle")
      : t("accounts.add.guide.howTo", { label: t(preset.authLabel) });
  const guideIntro = isOauth
    ? t("accounts.add.guide.oauthIntro")
    : isCustom
      ? t("accounts.add.guide.customIntro")
      : t("accounts.add.guide.presetIntro");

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
        aria-label={t("accounts.add.title")}
      >
        <header className="add-account-header">
          <div className="modal-title">
            <span className="add-account-mark app-mark">
              <img src={appIcon} alt="" draggable={false} />
            </span>
            <div className="modal-title-text">
              <h2>{t("accounts.add.title")}</h2>
              <p>{t("accounts.add.subtitle")}</p>
            </div>
          </div>
          <button type="button" className="icon-button" onClick={onClose} title={t("common.close")}>
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="provider-picker" role="group" aria-label={t("accounts.add.providers")}>
          {PROVIDER_ORDER.map((id) => {
            const item = PROVIDERS[id];
            return (
              <button
                type="button"
                key={id}
                className={`provider-tile ${provider === id ? "active" : ""}`}
                aria-pressed={provider === id}
                aria-label={t(item.name)}
                title={t(item.name)}
                onClick={() => setProvider(id)}
              >
                <span className="provider-tile-icon">
                  <ProviderIcon provider={id} size={id === "qq" ? 27 : 29} />
                </span>
                <span className="provider-tile-name">{t(item.name)}</span>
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
                  <span className="spinner" /> {t("accounts.add.oauth.waiting")}
                </div>
                <p>
                  <Trans
                    i18nKey="accounts.add.oauth.instructions"
                    components={{
                      link: (
                        <button
                          type="button"
                          className="guide-link inline"
                          onClick={() => openGuide(oauthFlow.verificationUri)}
                        />
                      ),
                      icon: <ArrowUpRightIcon size={12} />,
                    }}
                  />
                </p>
                {copied ? (
                  <p className="oauth-copied-hint">{t("accounts.add.oauth.copied")}</p>
                ) : null}
                <div className="oauth-code">
                  <code>{oauthFlow.userCode}</code>
                  <button type="button" className="oauth-copy" onClick={() => void copyUserCode()}>
                    {t(copied ? "common.copied" : "common.copy")}
                  </button>
                </div>
                <div className="oauth-wait-foot">
                  <span>{t("accounts.add.oauth.autoContinue")}</span>
                  <button type="button" className="guide-link" onClick={cancelOauth}>
                    {t("accounts.add.oauth.cancel")}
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
                        <strong>{t("accounts.add.microsoft.title")}</strong>
                        <p>{t("accounts.add.microsoft.desc")}</p>
                      </div>
                    </div>
                  ) : (
                    <div className="oauth-setup" role="note">
                      <strong>{t("accounts.add.microsoft.setupTitle")}</strong>
                      <p>{t("accounts.add.microsoft.setupDesc")}</p>
                      {onOpenSettings && (
                        <button
                          type="button"
                          className="guide-link"
                          onClick={() => {
                            onClose();
                            onOpenSettings();
                          }}
                        >
                          {t("accounts.add.microsoft.openSettings")}
                          <ArrowUpRightIcon size={12} />
                        </button>
                      )}
                    </div>
                  )
                ) : (
                  <>
                    <label className="field">
                      <span>{t("accounts.add.email")}</span>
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
                      <label htmlFor="add-account-password">{t(preset.authLabel)}</label>
                      <span className="password-input">
                        <input
                          id="add-account-password"
                          type={showPassword ? "text" : "password"}
                          placeholder={
                            PASSWORD_PLACEHOLDERS[provider]
                              ? t(PASSWORD_PLACEHOLDERS[provider])
                              : ""
                          }
                          value={password}
                          onChange={(event) => setPassword(event.target.value)}
                          autoComplete="current-password"
                          spellCheck={false}
                        />
                        <button
                          type="button"
                          className="field-eye"
                          aria-label={t(
                            showPassword ? "accounts.add.hideSecret" : "accounts.add.showSecret",
                          )}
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
                            {t("accounts.add.imapGroup")} <em className="field-optional">IMAP</em>
                          </span>
                          <div className="server-row">
                            <label className="field server-host">
                              <span>{t("accounts.add.server")}</span>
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
                              <span>{t("accounts.add.port")}</span>
                              <input
                                type="text"
                                inputMode="numeric"
                                placeholder="993"
                                value={imapPort}
                                onChange={(event) => setImapPort(event.target.value)}
                              />
                            </label>
                            <label className="field server-security">
                              <span>{t("accounts.add.securityLabel")}</span>
                              <select
                                value={imapSecurity}
                                onChange={(event) =>
                                  changeImapSecurity(event.target.value as ServerSecurity)
                                }
                              >
                                {SECURITY_OPTIONS.map((option) => (
                                  <option key={option.value} value={option.value}>
                                    {option.labelKey ? t(option.labelKey) : option.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                        </div>

                        <div className="server-group">
                          <span className="server-group-title">
                            {t("accounts.add.smtpGroup")} <em className="field-optional">SMTP</em>
                          </span>
                          <div className="server-row">
                            <label className="field server-host">
                              <span>{t("accounts.add.server")}</span>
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
                              <span>{t("accounts.add.port")}</span>
                              <input
                                type="text"
                                inputMode="numeric"
                                placeholder="587"
                                value={smtpPort}
                                onChange={(event) => setSmtpPort(event.target.value)}
                              />
                            </label>
                            <label className="field server-security">
                              <span>{t("accounts.add.securityLabel")}</span>
                              <select
                                value={smtpSecurity}
                                onChange={(event) =>
                                  changeSmtpSecurity(event.target.value as ServerSecurity)
                                }
                              >
                                {SECURITY_OPTIONS.map((option) => (
                                  <option key={option.value} value={option.value}>
                                    {option.labelKey ? t(option.labelKey) : option.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                        </div>

                        <label className="field">
                          <span>
                            {t("accounts.add.username")}{" "}
                            <em className="field-optional">{t("accounts.add.usernameHint")}</em>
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
                        {t("accounts.add.displayName")}{" "}
                        <em className="field-optional">{t("accounts.add.optional")}</em>
                      </span>
                      <input
                        type="text"
                        maxLength={60}
                        placeholder={t("accounts.add.displayNamePlaceholder")}
                        value={displayName}
                        onChange={(event) => setDisplayName(event.target.value)}
                      />
                    </label>

                    <label className="field">
                      <span>
                        {t("accounts.add.senderName")}{" "}
                        <em className="field-optional">{t("accounts.add.optional")}</em>
                      </span>
                      <input
                        type="text"
                        maxLength={60}
                        placeholder={t("accounts.add.senderNamePlaceholder")}
                        value={senderName}
                        onChange={(event) => setSenderName(event.target.value)}
                      />
                    </label>
                  </div>
                  <p className="field-hint">{t("accounts.add.senderNameHint")}</p>
                </div>

                <div className="avatar-field">
                  <span className="field-label">
                    {t("accounts.add.avatar")}{" "}
                    <em className="field-optional">{t("accounts.add.optional")}</em>
                  </span>
                  <div className="avatar-picker">
                    <button
                      type="button"
                      className="avatar-picker-button"
                      onClick={() => void chooseAvatar()}
                      aria-label={t(
                        avatar ? "accounts.add.changeAvatar" : "accounts.add.chooseAvatar",
                      )}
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
                          {t(avatar ? "accounts.add.changeImage" : "accounts.add.chooseImage")}
                        </button>
                        {avatar && (
                          <button
                            type="button"
                            className="avatar-picker-link muted"
                            onClick={() => setAvatar("")}
                            disabled={avatarBusy}
                          >
                            {t("common.remove")}
                          </button>
                        )}
                      </div>
                      <span className="avatar-picker-hint">{t("accounts.add.avatarHint")}</span>
                    </div>
                  </div>
                </div>
              </>
            )}

            </div>

            <footer className="modal-footer">
              <span className="privacy-note">{t("accounts.add.privacy")}</span>
              <div className="modal-buttons">
                <button type="button" className="secondary" onClick={onClose} disabled={busy}>
                  {t("common.cancel")}
                </button>
                <button
                  type="submit"
                  className="primary"
                  disabled={busy || oauthBusy || (isOauth && !oauthConfigured) || Boolean(oauthFlow)}
                >
                  {busy || oauthBusy ? <span className="spinner" /> : null}
                  {isOauth
                    ? oauthBusy
                      ? t("common.connecting")
                      : t("accounts.add.microsoft.signIn")
                    : busy
                      ? t("common.connecting")
                      : t("accounts.add.testAndAdd")}
                </button>
              </div>
            </footer>
          </form>

          <aside
            className="add-account-guide"
            aria-label={t("accounts.add.guide.label", { provider: t(preset.name) })}
          >
            <div className="guide-provider">
              <span className="guide-provider-icon">
                <ProviderIcon provider={provider} size={30} />
              </span>
              <div className="guide-provider-text">
                <strong>{t(preset.name)}</strong>
                <span>{t(preset.authHint)}</span>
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
                    <p>{t("accounts.add.guide.oauthStep1")}</p>
                  </div>
                </li>
                <li>
                  <span className="guide-step-index">2</span>
                  <div className="guide-step-body">
                    <p>{t("accounts.add.guide.oauthStep2")}</p>
                  </div>
                </li>
                <li>
                  <span className="guide-step-index">3</span>
                  <div className="guide-step-body">
                    <p>{t("accounts.add.guide.oauthStep3")}</p>
                  </div>
                </li>
              </ol>
            ) : preset.steps.length > 0 ? (
              <ol className="guide-steps">
                {preset.steps.map((step, index) => (
                  <li key={step.url}>
                    <span className="guide-step-index">{index + 1}</span>
                    <div className="guide-step-body">
                      <p>{t(step.text)}</p>
                      <button
                        type="button"
                        className="guide-link"
                        onClick={() => openGuide(step.url)}
                      >
                        {t(step.action)}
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
                  <Trans i18nKey="accounts.add.guide.imapTip" components={{ strong: <strong /> }} />
                </li>
                <li>
                  <Trans i18nKey="accounts.add.guide.smtpTip" components={{ strong: <strong /> }} />
                </li>
                <li>{t("accounts.add.guide.usernameTip")}</li>
              </ul>
            )}

            <p className="guide-note">{t(preset.help)}</p>

            <div className="guide-tip">
              <span className="guide-tip-icon">
                <LockIcon size={14} />
              </span>
              <div className="guide-tip-copy">
                {isOauth ? (
                  <>
                    <strong>{t("accounts.add.tip.title")}</strong>
                    <span>{t("accounts.add.tip.oauth")}</span>
                  </>
                ) : (
                  <>
                    <strong>{t("accounts.add.tip.title")}</strong>
                    <span>
                      {isCustom
                        ? t("accounts.add.tip.custom")
                        : provider === "icloud"
                          ? t("accounts.add.tip.icloud")
                          : t("accounts.add.tip.code")}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="guide-security">
              <LockIcon size={13} />
              <span>
                {t(
                  isOauth
                    ? "accounts.add.tokenKeychain"
                    : "accounts.add.credentialsKeychain",
                )}
              </span>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}