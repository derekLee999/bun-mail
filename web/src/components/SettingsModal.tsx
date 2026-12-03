import { useEffect, useState, type CSSProperties } from "react";
import {
  AI_PROTOCOLS,
  TRANSLATE_TARGETS,
  type AiProtocol,
  type AiTestResult,
  type AiTranslationConfig,
  type TranslateTarget,
} from "@shared/translate";
import { api } from "../api.ts";
import { CloseIcon, SettingsIcon, SlidersIcon } from "./Icons.tsx";
import TranslateIcon from "./TranslateIcon.tsx";
import { THEME_OPTIONS, type ThemePreference } from "../lib/theme.ts";

type SettingsSection = "appearance" | "translate";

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
  icon: typeof SlidersIcon | typeof TranslateIcon;
}> = [
  { id: "appearance", label: "通用设置", icon: SlidersIcon },
  { id: "translate", label: "翻译设置", icon: TranslateIcon },
];

/**
 * One window for app preferences: appearance plus translation settings.
 *
 * A left rail keeps room for more sections. The component is mounted only
 * while the window is open, so closing it drops every input, request and
 * listener it created instead of leaving a hidden dialog alive in the DOM.
 */
export default function SettingsModal({
  themePreference,
  onThemeChange,
  target,
  onChange,
  onClose,
  onAiChanged,
}: SettingsModalProps) {
  const [section, setSection] = useState<SettingsSection>("appearance");
  const [ai, setAi] = useState<AiTranslationConfig | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [protocol, setProtocol] = useState<AiProtocol>("openai-chat");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [testing, setTesting] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [tested, setTested] = useState<AiTestResult | null>(null);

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

    return () => {
      cancelled = true;
    };
  }, []);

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
  return (
    <div className="modal-overlay settings-overlay">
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