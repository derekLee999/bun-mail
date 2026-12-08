import { useCallback, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import type { Account, MicrosoftOAuthConfig } from "@shared/types";
import { PROVIDERS } from "@shared/providers";
import { api } from "../api.ts";
import { i18n } from "../i18n.ts";
import { copyText } from "../lib/clipboard.ts";
import { describeError } from "../lib/errors.ts";
import { useModalFocus } from "../lib/modal-focus.ts";
import ProviderIcon from "./ProviderIcon.tsx";
import { ArrowUpRightIcon, CloseIcon, LockIcon, MailIcon } from "./Icons.tsx";

interface ReauthModalProps {
  account: Account;
  onClose: () => void;
  onDone: () => void;
}

interface OAuthFlowState {
  flowId: string;
  userCode: string;
  verificationUri: string;
}

export default function ReauthModal({ account, onClose, onDone }: ReauthModalProps) {
  const { t } = useTranslation();
  const preset = PROVIDERS[account.provider];
  const isOauth = preset.auth === "oauth";

  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [oauthConfig, setOauthConfig] = useState<MicrosoftOAuthConfig | null>(null);
  const [oauthFlow, setOauthFlow] = useState<OAuthFlowState | null>(null);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollToken = useRef(0);
  const aliveRef = useRef(true);
  const overlayRef = useRef<HTMLDivElement>(null);
  useModalFocus(overlayRef);

  const stopPolling = useCallback(() => {
    pollToken.current += 1;
    if (pollTimer.current) {
      clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    setPassword("");
    setError(null);
    setBusy(false);
    setOauthFlow(null);
    setOauthBusy(false);
    setCopied(false);
    stopPolling();
    if (isOauth) {
      void api
        .microsoftOAuth()
        .then((config) => {
          if (aliveRef.current) setOauthConfig(config);
        })
        .catch(() => {
          if (aliveRef.current) setOauthConfig({ configured: false, clientId: "" });
        });
    }
    return () => {
      aliveRef.current = false;
      stopPolling();
    };
  }, [account.id, isOauth, stopPolling]);

  const startLogin = async () => {
    if (!oauthConfig?.configured) {
      setError(i18n.t("accounts.add.microsoft.notConfigured"));
      return;
    }
    setOauthBusy(true);
    setError(null);
    setCopied(false);
    try {
      const flow = await api.startMicrosoftLogin({
        mode: "reauth",
        accountId: account.id,
      });
      setOauthFlow({
        flowId: flow.flowId,
        userCode: flow.userCode,
        verificationUri: flow.verificationUri,
      });
      void api.openExternal(flow.verificationUri).catch(() => {});
      beginPolling(flow.flowId, flow.interval);
    } catch (err) {
      setOauthBusy(false);
      setError(describeError(err));
    }
  };

  const beginPolling = (flowId: string, intervalSeconds: number) => {
    stopPolling();
    // stopPolling() already bumped the token; reuse it for this run.
    const token = pollToken.current;
    const schedule = (seconds: number) => {
      if (pollTimer.current) clearTimeout(pollTimer.current);
      pollTimer.current = setTimeout(
        () => {
          if (!aliveRef.current || token !== pollToken.current) return;
          void api
            .pollMicrosoftLogin(flowId)
            .then((result) => {
              if (!aliveRef.current || token !== pollToken.current) return;
              if (result.status === "connected" && result.account) {
                stopPolling();
                onDone();
                return;
              }
              schedule(result.retryAfter ?? 4);
            })
            .catch((err) => {
              if (!aliveRef.current || token !== pollToken.current) return;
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
  };

  const cancelLogin = () => {
    stopPolling();
    setOauthFlow(null);
    setOauthBusy(false);
    setError(null);
  };

  const submitPassword = async () => {
    if (!password) {
      setError(i18n.t("accounts.reauth.missingSecret"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.setPassword(account.id, password);
      onDone();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const copyUserCode = async () => {
    if (!oauthFlow) return;
    if (await copyText(oauthFlow.userCode)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_800);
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
      <div
        className="modal reauth"
        role="dialog"
        aria-modal="true"
        aria-labelledby="reauth-modal-title"
      >
        <header className="modal-header">
          <div className="modal-title">
            <MailIcon size={18} />
            <h2 id="reauth-modal-title">
              {t(isOauth ? "accounts.reauth.oauthTitle" : "accounts.reauth.passwordTitle")}
            </h2>
          </div>
          <button className="icon-button" onClick={onClose} title={t("common.close")}>
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="reauth-account-card">
          <span className="guide-provider-icon">
            <ProviderIcon provider={account.provider} size={30} />
          </span>
          <div className="reauth-account-copy">
            <strong>{account.displayName}</strong>
            <span>{account.email}</span>
          </div>
        </div>

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        {isOauth ? (
          oauthFlow ? (
            <div className="oauth-wait" role="status">
              <div className="oauth-wait-title">
                <span className="spinner" /> {t("accounts.add.oauth.waiting")}
              </div>
              <p>
                <Trans
                  i18nKey="accounts.reauth.oauth.instructions"
                  components={{
                    link: (
                      <button
                        type="button"
                        className="guide-link inline"
                        onClick={() => {
                          if (oauthFlow.verificationUri) {
                            void api.openExternal(oauthFlow.verificationUri).catch(() => {});
                          }
                        }}
                      />
                    ),
                    icon: <ArrowUpRightIcon size={12} />,
                  }}
                />
              </p>
              <div className="oauth-code">
                <code>{oauthFlow.userCode}</code>
                <button type="button" className="oauth-copy" onClick={() => void copyUserCode()}>
                  {t(copied ? "common.copied" : "common.copy")}
                </button>
              </div>
              <div className="oauth-wait-foot">
                <span>{t("accounts.reauth.oauth.autoContinue")}</span>
                <button type="button" className="guide-link" onClick={cancelLogin}>
                  {t("accounts.add.oauth.cancel")}
                </button>
              </div>
            </div>
          ) : (
            <div className="oauth-intro">
              <span className="oauth-intro-mark">
                <LockIcon size={17} />
              </span>
              <div>
                <strong>{t("accounts.reauth.oauth.expiredTitle")}</strong>
                <p>{t("accounts.reauth.oauth.expiredDesc")}</p>
              </div>
            </div>
          )
        ) : (
          <>
            <label className="field">
              <span>{t(preset.authLabel)}</span>
              <input
                type="password"
                autoFocus
                placeholder={
                  account.provider === "gmail"
                    ? t("accounts.add.password.gmail")
                    : account.provider === "icloud"
                      ? "xxxx-xxxx-xxxx-xxxx"
                      : account.provider === "imap"
                        ? t("accounts.add.password.imap")
                        : t("accounts.reauth.newCode")
                }
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void submitPassword();
                }}
              />
            </label>

            <div className="provider-help">
              <strong>
                {t(preset.name)} · {t(preset.authLabel)}
              </strong>
              <p>{t(preset.help)}</p>
              <p>{t("accounts.reauth.reconnectNote")}</p>
            </div>
          </>
        )}

        <footer className="modal-footer">
          <span className="privacy-note">
            {t(isOauth ? "accounts.reauth.tokenNote" : "accounts.reauth.credentialsNote")}
          </span>
          <div className="modal-buttons">
            <button className="secondary" onClick={onClose} disabled={busy || oauthBusy}>
              {t("common.cancel")}
            </button>
            {isOauth ? (
              <button
                className="primary"
                onClick={() => void startLogin()}
                disabled={oauthBusy || Boolean(oauthFlow) || oauthConfig?.configured === false}
              >
                {oauthBusy ? <span className="spinner" /> : null}
                {t(oauthBusy ? "common.connecting" : "accounts.reauth.signIn")}
              </button>
            ) : (
              <button className="primary" onClick={() => void submitPassword()} disabled={busy}>
                {busy ? <span className="spinner" /> : null}
                {t(busy ? "accounts.reauth.verifying" : "accounts.reauth.saveAndReconnect")}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}