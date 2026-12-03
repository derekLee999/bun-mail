import { useEffect, useState } from "react";
import {
  AI_PROTOCOLS,
  TRANSLATE_TARGETS,
  type AiProtocol,
  type AiTestResult,
  type AiTranslationConfig,
  type TranslateTarget,
} from "@shared/translate";
import { api } from "../api.ts";
import { CloseIcon } from "./Icons.tsx";
import TranslateIcon from "./TranslateIcon.tsx";

interface TranslateSettingsModalProps {
  open: boolean;
  target: TranslateTarget;
  onChange: (target: TranslateTarget) => void;
  onClose: () => void;
  /** Called after AI is enabled, disabled or cleared, so open threads refresh. */
  onAiChanged?: () => void;
}

export default function TranslateSettingsModal({
  open,
  target,
  onChange,
  onClose,
  onAiChanged,
}: TranslateSettingsModalProps) {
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
    if (!open) {
      setApiKey("");
      setTested(null);
      return;
    }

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
  }, [open]);

  if (!open) return null;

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

  return (
    <div
      className="modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="modal translate-settings"
        role="dialog"
        aria-modal="true"
        aria-label="翻译设置"
      >
        <header className="modal-header">
          <div className="modal-title">
            <span className="translate-settings-mark">
              <TranslateIcon size={17} />
            </span>
            <div className="modal-title-text">
              <h2>翻译设置</h2>
              <p>阅读外文邮件时，一键翻译成你的语言</p>
            </div>
          </div>
          <button type="button" className="icon-button" onClick={onClose} title="关闭">
            <CloseIcon size={18} />
          </button>
        </header>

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
                onChange={(event) => setProtocol(event.target.value as AiProtocol)}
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
              <button type="button" className="link" onClick={() => void disable()}>
                停用 AI
              </button>
            ) : null}
            {ai?.hasKey || ai?.baseUrl ? (
              <button type="button" className="link ai-clear" onClick={() => void clear()}>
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
            Base URL 填到版本根路径即可，例如 <code>https://api.deepseek.com</code> 或
            <code> https://api.openai.com/v1</code>；会自动补上所选协议的路径。密钥保存在
            macOS 钥匙串，不会返回给界面或写入邮件数据库。
          </p>
        </section>
      </div>
    </div>
  );
}
