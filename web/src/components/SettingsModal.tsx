import { useEffect, useRef, useState, type CSSProperties } from "react";
import type {
  Account,
  AutostartStatus,
  MicrosoftOAuthConfig,
  Signature,
  SignatureKind,
  SignatureState,
} from "@shared/types";
import {
  AI_PROTOCOLS,
  TRANSLATE_TARGETS,
  type AiProtocol,
  type AiTestResult,
  type AiTranslationConfig,
  type TranslateTarget,
} from "@shared/translate";
import {
  ALL_DAY_WINDOW,
  describeSoundWindow,
  validateSoundWindow,
  type NotificationSettings,
  type SoundWindow,
} from "@shared/notify";
import { api } from "../api.ts";
import {
  notificationBadgeState,
  notificationPermissionState,
  requestNotificationPermission,
} from "../lib/native.ts";
import { htmlToText, textToHtml } from "../lib/compose.ts";
import { useModalFocus } from "../lib/modal-focus.ts";
import {
  ArrowUpRightIcon,
  CloseIcon,
  EditIcon,
  SettingsIcon,
  SlidersIcon,
  UserIcon,
} from "./Icons.tsx";
import TranslateIcon from "./TranslateIcon.tsx";
import { THEME_OPTIONS, type ThemePreference } from "../lib/theme.ts";

type SettingsSection = "appearance" | "signatures" | "translate" | "accounts";

interface SettingsModalProps {
  themePreference: ThemePreference;
  onThemeChange: (preference: ThemePreference) => void;
  target: TranslateTarget;
  onChange: (target: TranslateTarget) => void;
  onClose: () => void;
  /** Called after AI is enabled, disabled or cleared, so open threads refresh. */
  onAiChanged?: () => void;
}

const SECTIONS: Array<{
  id: SettingsSection;
  label: string;
  icon: typeof SlidersIcon | typeof TranslateIcon | typeof EditIcon;
}> = [
  { id: "appearance", label: "通用设置", icon: SlidersIcon },
  { id: "signatures", label: "签名", icon: EditIcon },
  { id: "translate", label: "翻译设置", icon: TranslateIcon },
  { id: "accounts", label: "Outlook(未验证)", icon: UserIcon },
];

/** The signature open in the editor: its name and the text shown there. */
interface SignatureDraft {
  id: string;
  name: string;
  text: string;
}

/** "签名 N" with the smallest free N, used when no name was typed. */
function nextSignatureName(existing: Signature[]): string {
  const taken = new Set(existing.map((signature) => signature.name));
  for (let index = 1; ; index += 1) {
    const name = `签名 ${index}`;
    if (!taken.has(name)) return name;
  }
}

/**
 * One window for app preferences: appearance plus translation settings.
 *
 * A left rail keeps room for more sections. The component is mounted only
 * while the window is open, so closing it drops every input, request and
 * listener it created instead of leaving a hidden dialog alive in the DOM.
 */
/**
 * Why the Dock badge will not show although the switch is on. macOS draws the
 * badge only for an app that may send notifications and has "Badge application
 * icon" switched on, and the two are switched separately.
 */
function dockBadgeHint(permission: string | null, badgeState: string | null): string {
  if (permission === "denied" || permission === "not-determined") {
    return " · 系统未允许通知，角标不会显示；请在「系统设置 › 通知」中允许 Bun Mail 并开启「标记应用图标」";
  }
  if (permission === "granted" && badgeState === "disabled") {
    return " · 系统未开启「标记应用图标」，角标不会显示；请在「系统设置 › 通知」中开启";
  }
  return "";
}

export default function SettingsModal({
  themePreference,
  onThemeChange,
  target,
  onChange,
  onClose,
  onAiChanged,
}: SettingsModalProps) {
  const [section, setSection] = useState<SettingsSection>("appearance");
  const overlayRef = useRef<HTMLDivElement>(null);
  useModalFocus(overlayRef);
  const [ai, setAi] = useState<AiTranslationConfig | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [protocol, setProtocol] = useState<AiProtocol>("openai-chat");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [testing, setTesting] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [tested, setTested] = useState<AiTestResult | null>(null);
  const [oauth, setOauth] = useState<MicrosoftOAuthConfig | null>(null);
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthSaving, setOauthSaving] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [oauthSaved, setOauthSaved] = useState(false);
  const [autostart, setAutostart] = useState<AutostartStatus | null>(null);
  const [autostartSaving, setAutostartSaving] = useState(false);
  const [autostartError, setAutostartError] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<NotificationSettings | null>(null);
  const [notificationsSaving, setNotificationsSaving] = useState(false);
  const [notificationsError, setNotificationsError] = useState<string | null>(null);
  /** Local copy of the sound window while the user edits it. */
  const [windowDraft, setWindowDraft] = useState<SoundWindow>(ALL_DAY_WINDOW);
  const [soundDraftError, setSoundDraftError] = useState<string | null>(null);
  const [permission, setPermission] = useState<string | null>(null);
  const [badgeState, setBadgeState] = useState<string | null>(null);
  const [testSent, setTestSent] = useState(false);
  /** Newest valid choice waiting to be sent, and whether a save is running. */
  const pendingNotificationsRef = useRef<NotificationSettings | null>(null);
  const savingNotificationsRef = useRef(false);
  const [signatures, setSignatures] = useState<SignatureState | null>(null);
  const [signatureAccounts, setSignatureAccounts] = useState<Account[]>([]);
  const [signatureLoading, setSignatureLoading] = useState(false);
  const [signatureSaving, setSignatureSaving] = useState(false);
  const [signatureError, setSignatureError] = useState<string | null>(null);
  const [newSignatureName, setNewSignatureName] = useState("");
  const [signatureDraft, setSignatureDraft] = useState<SignatureDraft | null>(null);

  useEffect(() => {
    let cancelled = false;
    setAiLoading(true);
    setAiError(null);
    void api
      .aiStatus()
      .then((status) => {
        if (cancelled) return;
        setAi(status);
        setProtocol(status.protocol);
        setBaseUrl(status.baseUrl);
        setModel(status.model);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setAiError(
          `读取 AI 配置失败：${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        if (!cancelled) setAiLoading(false);
      });

    void api
      .microsoftOAuth()
      .then((config) => {
        if (cancelled) return;
        setOauth(config);
        setOauthClientId(config.clientId);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setOauthError(
          `读取 Microsoft 登录配置失败：${error instanceof Error ? error.message : String(error)}`,
        );
      });

    void api
      .autostart()
      .then((status) => {
        if (cancelled) return;
        setAutostart(status);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setAutostartError(
          `读取开机自启状态失败：${error instanceof Error ? error.message : String(error)}`,
        );
      });

    setSignatureLoading(true);
    void api
      .signatures()
      .then((state) => {
        if (cancelled) return;
        setSignatures(state);
        setSignatureError(null);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setSignatureError(
          `读取签名失败：${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        if (!cancelled) setSignatureLoading(false);
      });

    void api
      .accounts()
      .then((list) => {
        if (!cancelled) setSignatureAccounts(list);
      })
      .catch(() => {
        // The signature list still works without the account labels.
      });

    void api
      .notificationSettings()
      .then(async (settings) => {
        if (cancelled) return;
        setNotifications(settings);
        setWindowDraft(settings.soundWindow);
        if (settings.notify || settings.dockBadge) {
          setPermission(await notificationPermissionState());
          setBadgeState(await notificationBadgeState());
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setNotificationsError(
          `读取通知设置失败：${error instanceof Error ? error.message : String(error)}`,
        );
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const runSignatureAction = async (action: () => Promise<SignatureState>) => {
    setSignatureSaving(true);
    setSignatureError(null);
    try {
      const state = await action();
      setSignatures(state);
      return state;
    } catch (error) {
      setSignatureError(error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      setSignatureSaving(false);
    }
  };

  const addSignature = async () => {
    if (signatureSaving) return;
    const known = new Set(
      (signatures?.signatures ?? []).map((signature) => signature.id),
    );
    const name =
      newSignatureName.trim() || nextSignatureName(signatures?.signatures ?? []);
    const state = await runSignatureAction(() =>
      api.createSignature({ name, html: "" }),
    );
    if (!state) return;
    setNewSignatureName("");
    const created = state.signatures.find((signature) => !known.has(signature.id));
    if (created) {
      setSignatureDraft({ id: created.id, name: created.name, text: "" });
    }
  };

  const saveSignatureDraft = async () => {
    if (!signatureDraft || signatureSaving) return;
    const name = signatureDraft.name.trim();
    if (!name) {
      setSignatureError("请填写签名名称");
      return;
    }
    const state = await runSignatureAction(() =>
      api.updateSignature(signatureDraft.id, {
        name,
        html: textToHtml(signatureDraft.text),
      }),
    );
    if (state) setSignatureDraft(null);
  };

  const removeSignature = async (signature: Signature) => {
    if (signatureSaving) return;
    if (!window.confirm(`删除签名「${signature.name}」？`)) return;
    const state = await runSignatureAction(() => api.deleteSignature(signature.id));
    if (state && signatureDraft?.id === signature.id) setSignatureDraft(null);
  };

  const changeSignatureDefault = async (
    accountId: string,
    kind: SignatureKind,
    value: string,
  ) => {
    if (signatureSaving) return;
    await runSignatureAction(() =>
      api.setSignatureDefault({
        accountId,
        kind,
        signatureId: value || null,
      }),
    );
  };

  const toggleSignatureBelowQuote = async () => {
    if (!signatures || signatureSaving) return;
    await runSignatureAction(() =>
      api.setSignatureBelowQuote(!signatures.belowQuote),
    );
  };

  const saveMicrosoftConfig = async () => {
    setOauthSaving(true);
    setOauthError(null);
    setOauthSaved(false);
    try {
      const config = await api.setMicrosoftOAuth(oauthClientId.trim());
      setOauth(config);
      setOauthClientId(config.clientId);
      setOauthSaved(true);
      window.setTimeout(() => setOauthSaved(false), 2_400);
    } catch (error) {
      setOauthError(error instanceof Error ? error.message : String(error));
    } finally {
      setOauthSaving(false);
    }
  };

  const toggleAutostart = async () => {
    if (!autostart || autostartSaving) return;
    setAutostartSaving(true);
    setAutostartError(null);
    try {
      setAutostart(await api.setAutostart(!autostart.enabled));
    } catch (error) {
      setAutostartError(error instanceof Error ? error.message : String(error));
    } finally {
      setAutostartSaving(false);
    }
  };

  /**
   * Saves the whole notification choice. An invalid sound window never
   * reaches the server: the inputs keep what the user typed, the error
   * explains why, and the previous valid window stays in effect. Edits made
   * while a save is running are not dropped; the running loop sends the
   * newest one as soon as the current request finishes.
   */
  const saveNotifications = async (next: NotificationSettings) => {
    const check = validateSoundWindow(next.soundWindow);
    if (!check.ok) {
      setSoundDraftError(check.error);
      return;
    }
    setSoundDraftError(null);
    pendingNotificationsRef.current = { ...next, soundWindow: check.value };
    if (savingNotificationsRef.current) return;
    savingNotificationsRef.current = true;
    setNotificationsSaving(true);
    setNotificationsError(null);
    try {
      while (pendingNotificationsRef.current) {
        const wanted = pendingNotificationsRef.current;
        pendingNotificationsRef.current = null;
        try {
          const saved = await api.setNotificationSettings(wanted);
          setNotifications(saved);
          // Both the banner and the Dock badge need the system permission.
          if (saved.notify || saved.dockBadge) {
            requestNotificationPermission();
            setPermission(await notificationPermissionState());
            setBadgeState(await notificationBadgeState());
          }
        } catch (error) {
          pendingNotificationsRef.current = null;
          setNotificationsError(error instanceof Error ? error.message : String(error));
        }
      }
    } finally {
      savingNotificationsRef.current = false;
      setNotificationsSaving(false);
    }
  };

  const toggleNotify = () => {
    if (!notifications) return;
    void saveNotifications({ ...notifications, notify: !notifications.notify });
  };

  const toggleSound = () => {
    if (!notifications) return;
    void saveNotifications({ ...notifications, sound: !notifications.sound });
  };

  const toggleDockBadge = () => {
    if (!notifications) return;
    void saveNotifications({ ...notifications, dockBadge: !notifications.dockBadge });
  };

  /**
   * One time field changed. The pairing needs no explaining: an end earlier
   * than the start is the next day, equal times are the whole day. Only a
   * missing or malformed time is refused, with the reason.
   */
  const editWindow = (patch: Partial<SoundWindow>) => {
    const draft = { ...windowDraft, ...patch };
    setWindowDraft(draft);
    if (!notifications) return;
    const check = validateSoundWindow(draft);
    if (!check.ok) {
      setSoundDraftError(check.error);
      return;
    }
    void saveNotifications({ ...notifications, soundWindow: check.value });
  };

  const sendTest = async () => {
    setNotificationsError(null);
    try {
      await api.sendTestNotification();
      setTestSent(true);
      window.setTimeout(() => setTestSent(false), 2400);
      setPermission(await notificationPermissionState());
    } catch (error) {
      setNotificationsError(error instanceof Error ? error.message : String(error));
    }
  };

  const dirty = Boolean(
    ai &&
      (protocol !== ai.protocol ||
        baseUrl.trim() !== ai.baseUrl ||
        model.trim() !== ai.model ||
        apiKey.trim().length > 0),
  );
  const canTest =
    !testing && !aiLoading && baseUrl.trim().length > 0 && model.trim().length > 0;

  const test = async () => {
    if (!canTest) return;
    setTesting(true);
    setAiError(null);
    setTested(null);
    try {
      const result = await api.testAi({
        protocol,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKey.trim() || undefined,
      });
      setAi(result.status);
      setProtocol(result.status.protocol);
      setBaseUrl(result.status.baseUrl);
      setModel(result.status.model);
      setApiKey("");
      setTested(result);
      onAiChanged?.();
    } catch (error) {
      setAiError(error instanceof Error ? error.message : String(error));
    } finally {
      setTesting(false);
    }
  };

  const disable = async () => {
    setTesting(true);
    setAiError(null);
    setTested(null);
    try {
      setAi(await api.disableAi());
      onAiChanged?.();
    } catch (error) {
      setAiError(error instanceof Error ? error.message : String(error));
    } finally {
      setTesting(false);
    }
  };

  const clear = async () => {
    if (!window.confirm("确定清除 AI 配置和已保存的 API Key？")) return;
    setTesting(true);
    setAiError(null);
    setTested(null);
    try {
      const status = await api.clearAi();
      setAi(status);
      setProtocol(status.protocol);
      setBaseUrl("");
      setModel("");
      setApiKey("");
      onAiChanged?.();
    } catch (error) {
      setAiError(error instanceof Error ? error.message : String(error));
    } finally {
      setTesting(false);
    }
  };

  const statusLabel = ai?.verified
    ? "AI 翻译已启用"
    : ai?.hasKey
      ? "已保存密钥，尚未通过测试"
      : "未启用，使用 Google 翻译";

  const themeIndex = Math.max(
    0,
    THEME_OPTIONS.findIndex((option) => option.value === themePreference),
  );
  /** "全天播放" / "当天 06:00 – 18:00" / "跨天 20:00 – 次日 03:00". */
  const windowReading = describeSoundWindow(windowDraft);
  return (
    <div className="modal-overlay settings-overlay" ref={overlayRef}>
      <div
        className="modal settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="设置"
      >
        <header className="modal-header settings-header">
          <div className="modal-title">
            <span className="settings-mark">
              <SettingsIcon size={17} />
            </span>
            <div className="modal-title-text">
              <h2>设置</h2>
            </div>
          </div>
          <button type="button" className="icon-button" onClick={onClose} title="关闭">
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="settings-body">
          <nav className="settings-nav" aria-label="设置分类">
            {SECTIONS.map((item) => {
              const SectionIcon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`settings-nav-item ${active ? "active" : ""}`}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setSection(item.id)}
                >
                  <SectionIcon size={16} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="settings-panel">
            {section === "appearance" ? (
              <section aria-label="通用设置">
                <div
                  className="settings-group"
                  role="group"
                  aria-labelledby="settings-group-basic"
                >
                  <h3 className="settings-group-title" id="settings-group-basic">
                    基础
                  </h3>
                  <div className="settings-card">
                    <span className="settings-card-label">外观</span>
                    <div
                      className="theme-slider"
                      role="radiogroup"
                      aria-label="外观"
                      style={{ "--theme-index": themeIndex } as CSSProperties}
                    >
                      <span className="theme-slider-thumb" aria-hidden="true" />
                      {THEME_OPTIONS.map((option) => {
                        const active = themePreference === option.value;
                        return (
                          <button
                            key={option.value}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            className={`theme-slider-option ${active ? "active" : ""}`}
                            onClick={() => onThemeChange(option.value)}
                          >
                            {option.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="settings-card autostart-setting">
                    <div className="settings-card-copy">
                      <span className="settings-card-label">开机自启</span>
                      <span className="settings-card-hint">
                        {autostart && !autostart.supported
                          ? (autostart.reason ?? "当前环境不支持开机自启")
                          : "登录 macOS 后自动打开 Bun Mail"}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autostart?.enabled ?? false}
                      aria-label="开机自启"
                      className="settings-switch"
                      disabled={
                        autostartSaving ||
                        !autostart ||
                        (!autostart.supported && !autostart.enabled)
                      }
                      onClick={() => void toggleAutostart()}
                    >
                      <span className="settings-switch-thumb" aria-hidden="true" />
                    </button>
                  </div>

                  {autostartError ? (
                    <div className="form-error">{autostartError}</div>
                  ) : null}
                </div>

                <div
                  className="settings-group"
                  role="group"
                  aria-labelledby="settings-group-notify"
                >
                  <h3 className="settings-group-title" id="settings-group-notify">
                    通知
                  </h3>
                  <div className="settings-card">
                    <div className="settings-card-copy">
                      <span className="settings-card-label">消息通知</span>
                      <span className="settings-card-hint">
                        收到新邮件时显示系统通知，不受声音时段影响
                        {permission === "denied"
                          ? " · 系统未允许，请在「系统设置 › 通知」中开启"
                          : permission === "not-determined"
                            ? " · 请在系统弹出的提示中点「允许」"
                            : ""}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={notifications?.notify ?? false}
                      aria-label="消息通知"
                      className="settings-switch"
                      disabled={!notifications || notificationsSaving}
                      onClick={toggleNotify}
                    >
                      <span className="settings-switch-thumb" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="settings-card">
                    <div className="settings-card-copy">
                      <span className="settings-card-label">声音提示</span>
                      <span className="settings-card-hint">收到新邮件时播放提示音</span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={notifications?.sound ?? false}
                      aria-label="声音提示"
                      className="settings-switch"
                      disabled={!notifications || notificationsSaving}
                      onClick={toggleSound}
                    >
                      <span className="settings-switch-thumb" aria-hidden="true" />
                    </button>
                  </div>

                  {notifications?.sound ? (
                    <div className="settings-card">
                      <div className="settings-card-copy">
                        <span className="settings-card-label">声音时段</span>
                        <span className="settings-card-hint">
                          只在时段内播放提示音
                          {windowReading ? ` · ${windowReading}` : ""}
                        </span>
                      </div>
                      <div className="notification-window-times">
                        <label>
                          开始
                          <input
                            type="time"
                            value={windowDraft.start}
                            onChange={(event) => editWindow({ start: event.target.value })}
                          />
                        </label>
                        <label>
                          结束
                          <input
                            type="time"
                            value={windowDraft.end}
                            onChange={(event) => editWindow({ end: event.target.value })}
                          />
                        </label>
                      </div>
                    </div>
                  ) : null}

                  {soundDraftError ? (
                    <div className="form-error">{soundDraftError}</div>
                  ) : null}

                  <div className="settings-card">
                    <div className="settings-card-copy">
                      <span className="settings-card-label">未读数量角标</span>
                      <span className="settings-card-hint">
                        在程序坞图标上显示统一收件箱的未读数
                        {notifications?.dockBadge ? dockBadgeHint(permission, badgeState) : ""}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={notifications?.dockBadge ?? false}
                      aria-label="未读数量角标"
                      className="settings-switch"
                      disabled={!notifications || notificationsSaving}
                      onClick={toggleDockBadge}
                    >
                      <span className="settings-switch-thumb" aria-hidden="true" />
                    </button>
                  </div>

                  {/* Only a development build shows the test button. */}
                  {import.meta.env.DEV ? (
                    <div className="settings-card">
                      <div className="settings-card-copy">
                        <span className="settings-card-label">测试</span>
                        <span className="settings-card-hint">
                          {permission === "denied"
                            ? "系统未允许 Bun Mail 发送通知，请在「系统设置 › 通知」中开启"
                            : "发送一条系统通知并播放提示音"}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="secondary"
                        disabled={testSent}
                        onClick={() => void sendTest()}
                      >
                        {testSent ? "已发送" : "发送测试通知"}
                      </button>
                    </div>
                  ) : null}

                  {notificationsError ? (
                    <div className="form-error">{notificationsError}</div>
                  ) : null}
                </div>
              </section>
            ) : section === "signatures" ? (
              <section aria-label="签名">
                <h3 className="settings-panel-title">签名</h3>
                <p className="settings-panel-hint">
                  签名会添加到新邮件和回复中。每个账号可以分别选择新邮件、回复和转发使用的签名。
                </p>

                {signatureError ? <div className="form-error">{signatureError}</div> : null}

                <div className="settings-card signature-list">
                  {signatureLoading && !signatures ? (
                    <div className="signature-row">
                      <span className="signature-row-name">正在读取签名…</span>
                    </div>
                  ) : null}
                  {(signatures?.signatures ?? []).map((signature) => (
                    <div className="signature-row" key={signature.id}>
                      <span className="signature-row-name">{signature.name}</span>
                      <div className="signature-row-actions">
                        <button
                          type="button"
                          className="signature-button"
                          onClick={() =>
                            setSignatureDraft({
                              id: signature.id,
                              name: signature.name,
                              text: htmlToText(signature.html),
                            })
                          }
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="signature-button"
                          disabled={signatureSaving}
                          onClick={() => void removeSignature(signature)}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ))}
                  <div className="signature-row signature-row-new">
                    <input
                      value={newSignatureName}
                      onChange={(event) => setNewSignatureName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void addSignature();
                        }
                      }}
                      placeholder="新签名"
                      aria-label="新签名名称"
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      className="signature-button"
                      disabled={signatureSaving}
                      onClick={() => void addSignature()}
                    >
                      添加
                    </button>
                  </div>
                </div>

                {signatureDraft ? (
                  <div className="settings-card signature-editor">
                    <label className="field">
                      <span>名称</span>
                      <input
                        value={signatureDraft.name}
                        onChange={(event) =>
                          setSignatureDraft({
                            ...signatureDraft,
                            name: event.target.value,
                          })
                        }
                        spellCheck={false}
                        autoComplete="off"
                      />
                    </label>
                    <label className="field">
                      <span>内容</span>
                      <textarea
                        value={signatureDraft.text}
                        onChange={(event) =>
                          setSignatureDraft({
                            ...signatureDraft,
                            text: event.target.value,
                          })
                        }
                        rows={6}
                        placeholder={"例如：\n此致\n敬礼"}
                        spellCheck={false}
                      />
                    </label>
                    <div className="signature-editor-actions">
                      <button
                        type="button"
                        className="primary"
                        disabled={signatureSaving}
                        onClick={() => void saveSignatureDraft()}
                      >
                        {signatureSaving ? "正在保存…" : "保存"}
                      </button>
                      <button
                        type="button"
                        className="link"
                        disabled={signatureSaving}
                        onClick={() => setSignatureDraft(null)}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="settings-card signature-quote-setting">
                  <div className="settings-card-copy">
                    <span className="settings-card-label">签名置于引用文本下方</span>
                    <span className="settings-card-hint">
                      回复和转发时，把签名放在引用原文的下面；关闭时放在上面
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={signatures?.belowQuote ?? false}
                    aria-label="签名置于引用文本下方"
                    className="settings-switch"
                    disabled={signatureSaving || !signatures}
                    onClick={() => void toggleSignatureBelowQuote()}
                  >
                    <span className="settings-switch-thumb" aria-hidden="true" />
                  </button>
                </div>

                {signatureAccounts.map((account) => {
                  const defaults = signatures?.defaults[account.id];
                  return (
                    <div className="settings-card signature-account" key={account.id}>
                      <span className="signature-account-email">{account.email}</span>
                      <label className="signature-default">
                        <span>新邮件</span>
                        <select
                          value={defaults?.new ?? ""}
                          disabled={signatureSaving}
                          onChange={(event) =>
                            void changeSignatureDefault(
                              account.id,
                              "new",
                              event.target.value,
                            )
                          }
                        >
                          <option value="">无</option>
                          {(signatures?.signatures ?? []).map((signature) => (
                            <option key={signature.id} value={signature.id}>
                              {signature.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="signature-default">
                        <span>回复和转发</span>
                        <select
                          value={defaults?.reply ?? ""}
                          disabled={signatureSaving}
                          onChange={(event) =>
                            void changeSignatureDefault(
                              account.id,
                              "reply",
                              event.target.value,
                            )
                          }
                        >
                          <option value="">无</option>
                          {(signatures?.signatures ?? []).map((signature) => (
                            <option key={signature.id} value={signature.id}>
                              {signature.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  );
                })}
              </section>
            ) : section === "accounts" ? (
              <section aria-label="账户登录">
                <h3 className="settings-panel-title">Outlook(未验证)</h3>
                <p className="settings-panel-hint">
                  Outlook 使用 Microsoft OAuth 登录。填写你自己的 Azure 公共客户端 ID 后，
                  添加 Outlook 账号时即可完成授权。（Azure订阅对账号审核较严格，本人注册未通过，因此暂时无法验证）
                </p>

                <div className="settings-card oauth-setting">
                  <div className="oauth-setting-head">
                    <span className="settings-card-label">Microsoft 登录</span>
                    <span className={`ai-status ${oauth?.configured ? "on" : ""}`}>
                      <span className="ai-status-dot" />
                      {oauth?.configured ? "已配置" : "未配置"}
                    </span>
                  </div>

                  <label className="field">
                    <span>应用程序(客户端) ID</span>
                    <input
                      value={oauthClientId}
                      onChange={(event) => {
                        setOauthClientId(event.target.value);
                        setOauthSaved(false);
                      }}
                      placeholder="00000000-0000-0000-0000-000000000000"
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </label>

                  <div className="ai-actions">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => void saveMicrosoftConfig()}
                      disabled={oauthSaving}
                    >
                      {oauthSaving ? "正在保存…" : "保存"}
                    </button>
                    <button
                      type="button"
                      className="link"
                      onClick={() =>
                        void api.openExternal(
                          "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
                        )
                      }
                    >
                      打开 Azure 应用注册
                      <ArrowUpRightIcon size={12} />
                    </button>
                    {oauthSaved ? <span className="ai-dirty">已保存</span> : null}
                  </div>

                  {oauthError ? <div className="form-error">{oauthError}</div> : null}

                  <p className="field-hint">
                    在 Azure 门户注册一个「公共客户端」应用：平台选「移动和桌面应用程序」，
                    并在「身份验证」里把「允许公共客户端流」设为「是」（不需要 client secret）。
                    再添加 <code>IMAP.AccessAsUser.All</code> 和 <code>SMTP.Send</code> 委派权限。
                    client ID 不是密钥，可以安全地保存在本机；清空后保存即可移除。
                  </p>
                </div>
              </section>
            ) : (
              <section aria-label="翻译设置">
                <h3 className="settings-panel-title">翻译设置</h3>
                <p className="settings-panel-hint">
                  阅读外文邮件时，一键翻译成你的语言。
                </p>

                <label className="field translate-target-field">
                  <span>目标语言</span>
                  <select
                    value={target}
                    onChange={(event) => onChange(event.target.value as TranslateTarget)}
                  >
                    {TRANSLATE_TARGETS.map((item) => (
                      <option key={item.code} value={item.code}>
                        {item.label}（{item.code}）
                      </option>
                    ))}
                  </select>
                </label>
                <p className="field-hint">
                  默认跟随系统首选语言。阅读器只在邮件语言与目标语言不同时显示翻译按钮。
                </p>

                <div className="translate-divider" />

                <section className="ai-settings" aria-label="AI 翻译">
                  <div className="ai-settings-head">
                    <div>
                      <h3>AI 翻译</h3>
                      <p>测试通过后优先使用 AI；未启用或调用失败时自动回退 Google。</p>
                    </div>
                    <span className={`ai-status ${ai?.verified ? "on" : ""}`}>
                      <span className="ai-status-dot" />
                      {statusLabel}
                    </span>
                  </div>

                  <div className="ai-form-grid">
                    <label className="field ai-protocol-field">
                      <span>协议</span>
                      <select
                        value={protocol}
                        onChange={(event) =>
                          setProtocol(event.target.value as AiProtocol)
                        }
                      >
                        {AI_PROTOCOLS.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>模型 ID</span>
                      <input
                        value={model}
                        onChange={(event) => setModel(event.target.value)}
                        placeholder="例如 deepseek-flash"
                        spellCheck={false}
                        autoComplete="off"
                      />
                    </label>
                    <label className="field ai-wide">
                      <span>Base URL</span>
                      <input
                        value={baseUrl}
                        onChange={(event) => setBaseUrl(event.target.value)}
                        placeholder="https://api.example.com/v1"
                        spellCheck={false}
                        autoComplete="off"
                      />
                    </label>
                    <label className="field ai-wide">
                      <span>API Key</span>
                      <input
                        type="password"
                        value={apiKey}
                        onChange={(event) => setApiKey(event.target.value)}
                        placeholder={
                          ai?.hasKey
                            ? `已保存 ${ai.keyHint ?? "密钥"}，留空表示不修改`
                            : "sk-..."
                        }
                        spellCheck={false}
                        autoComplete="new-password"
                      />
                    </label>
                  </div>

                  <div className="ai-actions">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => void test()}
                      disabled={!canTest}
                    >
                      {testing ? "测试中…" : "测试并启用"}
                    </button>
                    {ai?.verified ? (
                      <button
                        type="button"
                        className="link"
                        onClick={() => void disable()}
                      >
                        停用 AI
                      </button>
                    ) : null}
                    {ai?.hasKey || ai?.baseUrl ? (
                      <button
                        type="button"
                        className="link ai-clear"
                        onClick={() => void clear()}
                      >
                        清除配置
                      </button>
                    ) : null}
                    {dirty && ai?.verified ? (
                      <span className="ai-dirty">有未保存的修改，测试通过后生效</span>
                    ) : null}
                  </div>

                  {aiError ? <div className="form-error">{aiError}</div> : null}
                  {tested ? (
                    <div className="ai-test-result">
                      <strong>连接成功</strong>
                      <span>
                        {tested.model} · {tested.latencyMs} ms
                      </span>
                      <code>{tested.sample}</code>
                    </div>
                  ) : null}

                  <p className="field-hint">
                    Base URL 填到版本根路径即可，例如{" "}
                    <code>https://api.deepseek.com</code> 或
                    <code> https://api.openai.com/v1</code>；会自动补上所选协议的路径。
                    密钥保存在 macOS 钥匙串，不会返回给界面或写入邮件数据库。
                  </p>
                </section>
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
