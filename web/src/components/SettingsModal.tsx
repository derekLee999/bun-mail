import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Trans, useTranslation } from "react-i18next";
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
  soundWindowShape,
  validateSoundWindow,
  type NotificationSettings,
  type SoundWindow,
} from "@shared/notify";
import { api } from "../api.ts";
import { i18n } from "../i18n.ts";
import { describeError, noticeText } from "../lib/errors.ts";
import { LOCALE_OPTIONS, type LocalePreference } from "../lib/locale.ts";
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
  localePreference: LocalePreference;
  onLocaleChange: (preference: LocalePreference) => void;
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
  /** i18n key. */
  labelKey: string;
  icon: typeof SlidersIcon | typeof TranslateIcon | typeof EditIcon;
}> = [
  { id: "appearance", labelKey: "settings.sections.general", icon: SlidersIcon },
  { id: "signatures", labelKey: "settings.sections.signatures", icon: EditIcon },
  { id: "translate", labelKey: "settings.sections.translate", icon: TranslateIcon },
  { id: "accounts", labelKey: "settings.sections.accounts", icon: UserIcon },
];

/** The signature open in the editor: its name and the text shown there. */
interface SignatureDraft {
  id: string;
  name: string;
  text: string;
}

/** "Signature N" with the smallest free N, used when no name was typed. */
function nextSignatureName(existing: Signature[]): string {
  const taken = new Set(existing.map((signature) => signature.name));
  for (let index = 1; ; index += 1) {
    const name = i18n.t("settings.signatures.defaultName", { index });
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
    return i18n.t("settings.notify.badgeDenied");
  }
  if (permission === "granted" && badgeState === "disabled") {
    return i18n.t("settings.notify.badgeOff");
  }
  return "";
}

export default function SettingsModal({
  localePreference,
  onLocaleChange,
  themePreference,
  onThemeChange,
  target,
  onChange,
  onClose,
  onAiChanged,
}: SettingsModalProps) {
  const { t } = useTranslation();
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
        setAiError(i18n.t("settings.ai.loadFailed", { error: describeError(error) }));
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
          i18n.t("settings.accounts.loadFailed", { error: describeError(error) }),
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
          i18n.t("settings.autostart.loadFailed", { error: describeError(error) }),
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
          i18n.t("settings.signatures.loadFailed", { error: describeError(error) }),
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
          i18n.t("settings.notify.loadFailed", { error: describeError(error) }),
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
      setSignatureError(describeError(error));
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
      setSignatureError(i18n.t("settings.signatures.nameRequired"));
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
    if (!window.confirm(i18n.t("settings.signatures.deleteConfirm", { name: signature.name })))
      return;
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
      setOauthError(describeError(error));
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
      setAutostartError(describeError(error));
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
      setSoundDraftError(noticeText({ code: check.code }) ?? "");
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
          setNotificationsError(describeError(error));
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
      setSoundDraftError(noticeText({ code: check.code }) ?? "");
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
      setNotificationsError(describeError(error));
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
      setAiError(describeError(error));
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
      setAiError(describeError(error));
    } finally {
      setTesting(false);
    }
  };

  const clear = async () => {
    if (!window.confirm(i18n.t("settings.ai.clearConfirm"))) return;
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
      setAiError(describeError(error));
    } finally {
      setTesting(false);
    }
  };

  const statusLabel = ai?.verified
    ? t("settings.ai.statusEnabled")
    : ai?.hasKey
      ? t("settings.ai.statusKeySaved")
      : t("settings.ai.statusOff");

  const themeIndex = Math.max(
    0,
    THEME_OPTIONS.findIndex((option) => option.value === themePreference),
  );
  const windowShape = soundWindowShape(windowDraft);
  const windowReading = !windowShape
    ? ""
    : windowShape.kind === "all-day"
      ? t("notify.soundWindow.allDay")
      : windowShape.kind === "same-day"
        ? t("notify.soundWindow.sameDay", { start: windowShape.start, end: windowShape.end })
        : t("notify.soundWindow.crossDay", { start: windowShape.start, end: windowShape.end });
  const localeIndex = Math.max(
    0,
    LOCALE_OPTIONS.findIndex((option) => option.value === localePreference),
  );
  return (
    <div className="modal-overlay settings-overlay" ref={overlayRef}>
      <div
        className="modal settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("settings.title")}
      >
        <header className="modal-header settings-header">
          <div className="modal-title">
            <span className="settings-mark">
              <SettingsIcon size={17} />
            </span>
            <div className="modal-title-text">
              <h2>{t("settings.title")}</h2>
            </div>
          </div>
          <button type="button" className="icon-button" onClick={onClose} title={t("common.close")}>
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="settings-body">
          <nav className="settings-nav" aria-label={t("settings.nav")}>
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
                  <span>{t(item.labelKey)}</span>
                </button>
              );
            })}
          </nav>

          <div className="settings-panel">
            {section === "appearance" ? (
              <section aria-label={t("settings.sections.general")}>
                <div
                  className="settings-group"
                  role="group"
                  aria-labelledby="settings-group-basic"
                >
                  <h3 className="settings-group-title" id="settings-group-basic">
                    {t("settings.basic")}
                  </h3>
                  <div className="settings-card">
                    <div className="settings-card-copy">
                      <span className="settings-card-label">{t("settings.language.title")}</span>
                      <span className="settings-card-hint">{t("settings.language.hint")}</span>
                    </div>
                    <div
                      className="theme-slider language-slider"
                      role="radiogroup"
                      aria-label={t("settings.language.title")}
                      style={{ "--theme-index": localeIndex } as CSSProperties}
                    >
                      <span className="theme-slider-thumb" aria-hidden="true" />
                      {LOCALE_OPTIONS.map((option) => {
                        const active = localePreference === option.value;
                        return (
                          <button
                            key={option.value}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            className={`theme-slider-option ${active ? "active" : ""}`}
                            onClick={() => onLocaleChange(option.value)}
                          >
                            {option.labelKey ? t(option.labelKey) : option.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="settings-card">
                    <span className="settings-card-label">{t("settings.appearance.title")}</span>
                    <div
                      className="theme-slider"
                      role="radiogroup"
                      aria-label={t("settings.appearance.title")}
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
                            {t(option.labelKey)}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="settings-card autostart-setting">
                    <div className="settings-card-copy">
                      <span className="settings-card-label">{t("settings.autostart.title")}</span>
                      <span className="settings-card-hint">
                        {autostart && !autostart.supported
                          ? (noticeText(autostart.reason) ?? t("settings.autostart.unsupported"))
                          : t("settings.autostart.hint")}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autostart?.enabled ?? false}
                      aria-label={t("settings.autostart.title")}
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
                    {t("settings.notify.title")}
                  </h3>
                  <div className="settings-card">
                    <div className="settings-card-copy">
                      <span className="settings-card-label">{t("settings.notify.banner")}</span>
                      <span className="settings-card-hint">
                        {t("settings.notify.bannerHint")}
                        {permission === "denied"
                          ? t("settings.notify.denied")
                          : permission === "not-determined"
                            ? t("settings.notify.notDetermined")
                            : ""}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={notifications?.notify ?? false}
                      aria-label={t("settings.notify.banner")}
                      className="settings-switch"
                      disabled={!notifications || notificationsSaving}
                      onClick={toggleNotify}
                    >
                      <span className="settings-switch-thumb" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="settings-card">
                    <div className="settings-card-copy">
                      <span className="settings-card-label">{t("settings.notify.sound")}</span>
                      <span className="settings-card-hint">{t("settings.notify.soundHint")}</span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={notifications?.sound ?? false}
                      aria-label={t("settings.notify.sound")}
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
                        <span className="settings-card-label">{t("settings.notify.window")}</span>
                        <span className="settings-card-hint">
                          {t("settings.notify.windowHint")}
                          {windowReading ? (
                            <>
                              {" · "}
                              <span className="text-nowrap">{windowReading}</span>
                            </>
                          ) : null}
                        </span>
                      </div>
                      <div className="notification-window-times">
                        <label>
                          {t("settings.notify.start")}
                          <input
                            type="time"
                            value={windowDraft.start}
                            onChange={(event) => editWindow({ start: event.target.value })}
                          />
                        </label>
                        <label>
                          {t("settings.notify.end")}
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
                      <span className="settings-card-label">{t("settings.notify.badge")}</span>
                      <span className="settings-card-hint">
                        {t("settings.notify.badgeHint")}
                        {notifications?.dockBadge ? dockBadgeHint(permission, badgeState) : ""}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={notifications?.dockBadge ?? false}
                      aria-label={t("settings.notify.badge")}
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
                        <span className="settings-card-label">{t("settings.notify.test")}</span>
                        <span className="settings-card-hint">
                          {permission === "denied"
                            ? t("settings.notify.testDenied")
                            : t("settings.notify.testHint")}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="secondary"
                        disabled={testSent}
                        onClick={() => void sendTest()}
                      >
                        {t(testSent ? "settings.notify.sent" : "settings.notify.sendTest")}
                      </button>
                    </div>
                  ) : null}

                  {notificationsError ? (
                    <div className="form-error">{notificationsError}</div>
                  ) : null}
                </div>
              </section>
            ) : section === "signatures" ? (
              <section aria-label={t("settings.signatures.title")}>
                <h3 className="settings-panel-title">{t("settings.signatures.title")}</h3>
                <p className="settings-panel-hint">{t("settings.signatures.hint")}</p>

                {signatureError ? <div className="form-error">{signatureError}</div> : null}

                <div className="settings-card signature-list">
                  {signatureLoading && !signatures ? (
                    <div className="signature-row">
                      <span className="signature-row-name">{t("settings.signatures.loading")}</span>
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
                          {t("settings.signatures.edit")}
                        </button>
                        <button
                          type="button"
                          className="signature-button"
                          disabled={signatureSaving}
                          onClick={() => void removeSignature(signature)}
                        >
                          {t("common.delete")}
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
                      placeholder={t("settings.signatures.newPlaceholder")}
                      aria-label={t("settings.signatures.newName")}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      className="signature-button"
                      disabled={signatureSaving}
                      onClick={() => void addSignature()}
                    >
                      {t("settings.signatures.add")}
                    </button>
                  </div>
                </div>

                {signatureDraft ? (
                  <div className="settings-card signature-editor">
                    <label className="field">
                      <span>{t("settings.signatures.name")}</span>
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
                      <span>{t("settings.signatures.content")}</span>
                      <textarea
                        value={signatureDraft.text}
                        onChange={(event) =>
                          setSignatureDraft({
                            ...signatureDraft,
                            text: event.target.value,
                          })
                        }
                        rows={6}
                        placeholder={t("settings.signatures.contentPlaceholder")}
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
                        {t(signatureSaving ? "common.saving" : "common.save")}
                      </button>
                      <button
                        type="button"
                        className="link"
                        disabled={signatureSaving}
                        onClick={() => setSignatureDraft(null)}
                      >
                        {t("common.cancel")}
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="settings-card signature-quote-setting">
                  <div className="settings-card-copy">
                    <span className="settings-card-label">
                      {t("settings.signatures.belowQuote")}
                    </span>
                    <span className="settings-card-hint">
                      {t("settings.signatures.belowQuoteHint")}
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={signatures?.belowQuote ?? false}
                    aria-label={t("settings.signatures.belowQuote")}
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
                        <span>{t("settings.signatures.forNew")}</span>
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
                          <option value="">{t("common.none")}</option>
                          {(signatures?.signatures ?? []).map((signature) => (
                            <option key={signature.id} value={signature.id}>
                              {signature.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="signature-default">
                        <span>{t("settings.signatures.forReply")}</span>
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
                          <option value="">{t("common.none")}</option>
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
              <section aria-label={t("settings.accounts.title")}>
                <h3 className="settings-panel-title">{t("settings.accounts.panelTitle")}</h3>
                <p className="settings-panel-hint">{t("settings.accounts.hint")}</p>

                <div className="settings-card oauth-setting">
                  <div className="oauth-setting-head">
                    <span className="settings-card-label">{t("settings.accounts.microsoft")}</span>
                    <span className={`ai-status ${oauth?.configured ? "on" : ""}`}>
                      <span className="ai-status-dot" />
                      {t(oauth?.configured ? "settings.accounts.configured" : "settings.accounts.notConfigured")}
                    </span>
                  </div>

                  <label className="field">
                    <span>{t("settings.accounts.clientId")}</span>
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
                      {t(oauthSaving ? "common.saving" : "common.save")}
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
                      {t("settings.accounts.openAzure")}
                      <ArrowUpRightIcon size={12} />
                    </button>
                    {oauthSaved ? <span className="ai-dirty">{t("common.saved")}</span> : null}
                  </div>

                  {oauthError ? <div className="form-error">{oauthError}</div> : null}

                  <p className="field-hint">
                    <Trans i18nKey="settings.accounts.guide" components={{ code: <code /> }} />
                  </p>
                </div>
              </section>
            ) : (
              <section aria-label={t("settings.sections.translate")}>
                <h3 className="settings-panel-title">{t("settings.sections.translate")}</h3>
                <p className="settings-panel-hint">{t("settings.translate.hint")}</p>

                <label className="field translate-target-field">
                  <span>{t("settings.translate.target")}</span>
                  <select
                    value={target}
                    onChange={(event) => onChange(event.target.value as TranslateTarget)}
                  >
                    {TRANSLATE_TARGETS.map((item) => (
                      <option key={item.code} value={item.code}>
                        {t("settings.translate.targetOption", {
                          label: t(item.label),
                          code: item.code,
                        })}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="field-hint">{t("settings.translate.targetHint")}</p>

                <div className="translate-divider" />

                <section className="ai-settings" aria-label={t("settings.ai.title")}>
                  <div className="ai-settings-head">
                    <div>
                      <h3>{t("settings.ai.title")}</h3>
                      <p>{t("settings.ai.hint")}</p>
                    </div>
                    <span className={`ai-status ${ai?.verified ? "on" : ""}`}>
                      <span className="ai-status-dot" />
                      {statusLabel}
                    </span>
                  </div>

                  <div className="ai-form-grid">
                    <label className="field ai-protocol-field">
                      <span>{t("settings.ai.protocol")}</span>
                      <select
                        value={protocol}
                        onChange={(event) =>
                          setProtocol(event.target.value as AiProtocol)
                        }
                      >
                        {AI_PROTOCOLS.map((item) => (
                          <option key={item.id} value={item.id}>
                            {t(item.label)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>{t("settings.ai.model")}</span>
                      <input
                        value={model}
                        onChange={(event) => setModel(event.target.value)}
                        placeholder={t("settings.ai.modelPlaceholder")}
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
                            ? t("settings.ai.keySaved", { hint: ai.keyHint ?? t("settings.ai.key") })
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
                      {t(testing ? "settings.ai.testing" : "settings.ai.testAndEnable")}
                    </button>
                    {ai?.verified ? (
                      <button
                        type="button"
                        className="link"
                        onClick={() => void disable()}
                      >
                        {t("settings.ai.disable")}
                      </button>
                    ) : null}
                    {ai?.hasKey || ai?.baseUrl ? (
                      <button
                        type="button"
                        className="link ai-clear"
                        onClick={() => void clear()}
                      >
                        {t("settings.ai.clear")}
                      </button>
                    ) : null}
                    {dirty && ai?.verified ? (
                      <span className="ai-dirty">{t("settings.ai.dirty")}</span>
                    ) : null}
                  </div>

                  {aiError ? <div className="form-error">{aiError}</div> : null}
                  {tested ? (
                    <div className="ai-test-result">
                      <strong>{t("settings.ai.connected")}</strong>
                      <span>
                        {tested.model} · {tested.latencyMs} ms
                      </span>
                      <code>{tested.sample}</code>
                    </div>
                  ) : null}

                  <p className="field-hint">
                    <Trans i18nKey="settings.ai.guide" components={{ code: <code /> }} />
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
