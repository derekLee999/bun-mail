import { useCallback, useEffect, useRef, useState } from "react";
import type { Account, MicrosoftOAuthConfig } from "@shared/types";
import { PROVIDERS } from "@shared/providers";
import { api } from "../api.ts";
import { copyText } from "../lib/clipboard.ts";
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
      setError("尚未配置 Microsoft 登录，请先在 设置 → 账户登录 中填写 client ID");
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
      setError(err instanceof Error ? err.message : String(err));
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
              setError(err instanceof Error ? err.message : String(err));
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
            <h2 id="reauth-modal-title">{isOauth ? "重新登录 Microsoft" : "更新授权码"}</h2>
          </div>
          <button className="icon-button" onClick={onClose} title="关闭">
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
                <span className="spinner" /> 等待 Microsoft 授权…
              </div>
              <p>
                在浏览器中打开{" "}
                <button
                  type="button"
                  className="guide-link inline"
                  onClick={() => {
                    if (oauthFlow.verificationUri) {
                      void api.openExternal(oauthFlow.verificationUri).catch(() => {});
                    }
                  }}
                >
                  Microsoft 登录页
                  <ArrowUpRightIcon size={12} />
                </button>
                ，输入下面的一次性代码：
              </p>
              <div className="oauth-code">
                <code>{oauthFlow.userCode}</code>
                <button type="button" className="oauth-copy" onClick={() => void copyUserCode()}>
                  {copied ? "已复制" : "复制"}
                </button>
              </div>
              <div className="oauth-wait-foot">
                <span>授权完成后会自动重新连接。</span>
                <button type="button" className="guide-link" onClick={cancelLogin}>
                  取消登录
                </button>
              </div>
            </div>
          ) : (
            <div className="oauth-intro">
              <span className="oauth-intro-mark">
                <LockIcon size={17} />
              </span>
              <div>
                <strong>需要重新授权</strong>
                <p>
                  Microsoft 登录已过期或被撤销。重新登录后，本地缓存的邮件不会删除。
                </p>
              </div>
            </div>
          )
        ) : (
          <>
            <label className="field">
              <span>{preset.authLabel}</span>
              <input
                type="password"
                autoFocus
                placeholder={
                  account.provider === "gmail"
                    ? "16 位应用专用密码"
                    : account.provider === "icloud"
                      ? "xxxx-xxxx-xxxx-xxxx"
                      : account.provider === "imap"
                        ? "邮箱密码或授权码"
                        : "新的邮箱授权码"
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
                {preset.name} · {preset.authLabel}
              </strong>
              <p>{preset.help}</p>
              <p>更新后会自动重新连接，本地缓存的邮件不会删除。</p>
            </div>
          </>
        )}

        <footer className="modal-footer">
          <span className="privacy-note">
            {isOauth ? "登录令牌保存在 macOS 钥匙串。" : "凭据保存在 macOS 钥匙串。"}
          </span>
          <div className="modal-buttons">
            <button className="secondary" onClick={onClose} disabled={busy || oauthBusy}>
              取消
            </button>
            {isOauth ? (
              <button
                className="primary"
                onClick={() => void startLogin()}
                disabled={oauthBusy || Boolean(oauthFlow) || oauthConfig?.configured === false}
              >
                {oauthBusy ? <span className="spinner" /> : null}
                {oauthBusy ? "正在连接…" : "重新登录 Microsoft"}
              </button>
            ) : (
              <button className="primary" onClick={() => void submitPassword()} disabled={busy}>
                {busy ? <span className="spinner" /> : null}
                {busy ? "正在验证…" : "保存并重连"}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}