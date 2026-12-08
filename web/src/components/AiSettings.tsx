import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Button, Dialog, Glass, Input, Select } from "glisse";
import {
  AI_PROTOCOLS,
  AI_PROVIDERS,
  AI_THINKING_LEVELS,
  aiProviderPreset,
  aiThinkingLevels,
  type AiProtocol,
  type AiProviderId,
  type AiProviderStatus,
  type AiTestResult,
  type AiThinking,
  type AiTranslationConfig,
} from "@shared/translate";
import deepseekIcon from "../assets/ai/deepseek.png";
import minimaxIcon from "../assets/ai/minimax.png";
import { api } from "../api.ts";
import { i18n } from "../i18n.ts";
import { describeError } from "../lib/errors.ts";
import { RefreshIcon, SlidersIcon } from "./Icons.tsx";

/** Select value that flips the model field back to free text. */
const MANUAL_MODEL = "__manual__";

interface AiSettingsProps {
  /** Called after the provider in use changed, so open threads refresh. */
  onChanged?: () => void;
}

/** What the form holds for one provider: what was loaded, plus what was typed. */
interface AiDraft {
  protocol: AiProtocol;
  baseUrl: string;
  model: string;
  thinking: AiThinking;
  apiKey: string;
}

/** One draft per slot, so switching providers never drops what was typed. */
type AiDrafts = Record<AiProviderId, AiDraft>;

function draftFrom(status: AiProviderStatus): AiDraft {
  return {
    protocol: status.protocol,
    baseUrl: status.baseUrl,
    model: status.model,
    thinking: status.thinking,
    apiKey: "",
  };
}

function draftsFrom(config: AiTranslationConfig): AiDrafts {
  return Object.fromEntries(
    config.providers.map((provider) => [provider.id, draftFrom(provider)]),
  ) as AiDrafts;
}

type ProviderState = "active" | "verified" | "key" | "none";

function providerState(
  provider: AiProviderStatus,
  active: AiProviderId | null,
): ProviderState {
  if (provider.verified && provider.id === active) return "active";
  if (provider.verified) return "verified";
  if (provider.hasKey) return "key";
  return "none";
}

/**
 * The provider's mark. The two presets use their official icons (bundled PNGs
 * so they stay crisp offline); the free-form slot keeps a neutral glyph.
 */
function ProviderBadge({ id }: { id: AiProviderId }) {
  const icon = id === "deepseek" ? deepseekIcon : id === "minimax" ? minimaxIcon : null;
  if (!icon) {
    return (
      <span className="ai-provider-badge custom" aria-hidden="true">
        <SlidersIcon size={14} />
      </span>
    );
  }
  return (
    <img
      src={icon}
      width={26}
      height={26}
      alt=""
      draggable={false}
      className="ai-provider-badge"
    />
  );
}

/**
 * The AI translation card of the settings window: up to three providers, each
 * with its own configuration and key, and one of them in use.
 *
 * Clicking a preset fills the model ID and Base URL, so only the API key is
 * left to type. Every slot keeps what is saved in it, and what is typed but
 * not saved yet, when another slot is opened.
 */
export default function AiSettings({ onChanged }: AiSettingsProps) {
  const { t } = useTranslation();
  const [config, setConfig] = useState<AiTranslationConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<AiTestResult | null>(null);
  const [selected, setSelected] = useState<AiProviderId>("deepseek");
  const [drafts, setDrafts] = useState<AiDrafts | null>(null);
  const [confirming, setConfirming] = useState(false);
  /** Model IDs the endpoint listed for the values currently typed in. */
  const [models, setModels] = useState<string[]>([]);
  const [reading, setReading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void api
      .aiStatus()
      .then((status) => {
        if (cancelled) return;
        setConfig(status);
        setDrafts(draftsFrom(status));
        setSelected(
          status.active ?? status.providers.find((provider) => provider.hasKey)?.id ?? "deepseek",
        );
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setError(i18n.t("settings.ai.loadFailed", { error: describeError(error) }));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const current = config?.providers.find((provider) => provider.id === selected) ?? null;
  const draft = drafts?.[selected] ?? null;
  const preset = aiProviderPreset(selected);
  const activeId = config?.active ?? null;

  const edit = (patch: Partial<AiDraft>) => {
    setDrafts((previous) =>
      previous ? { ...previous, [selected]: { ...previous[selected], ...patch } } : previous,
    );
    // A different endpoint or key makes a listed set of models meaningless.
    if ("protocol" in patch || "baseUrl" in patch || "apiKey" in patch) setModels([]);
  };

  /** Takes a new status; `reset` is the one slot whose saved values replaced its draft. */
  const apply = (status: AiTranslationConfig, reset: AiProviderId | null) => {
    setConfig(status);
    if (!reset) return;
    const saved = status.providers.find((provider) => provider.id === reset);
    if (!saved) return;
    setDrafts((previous) => (previous ? { ...previous, [reset]: draftFrom(saved) } : previous));
  };

  /** Switching slots only changes what the form shows; nothing is dropped. */
  const select = (id: AiProviderId) => {
    setSelected(id);
    setError(null);
    setTested(null);
    setModels([]);
  };

  /** Asks the endpoint which models it offers, and turns the field into a list. */
  const readModels = async () => {
    if (!draft || reading || busy) return;
    setReading(true);
    setError(null);
    try {
      const result = await api.aiModels({
        provider: selected,
        protocol: draft.protocol,
        baseUrl: draft.baseUrl.trim(),
        apiKey: draft.apiKey.trim() || undefined,
      });
      if (result.models.length === 0) {
        setError(t("settings.ai.modelsEmpty"));
        return;
      }
      setModels(result.models);
      // A list has no blank entry: start from the first model when none is set.
      if (!draft.model.trim()) edit({ model: result.models[0]! });
    } catch (error) {
      setError(describeError(error));
    } finally {
      setReading(false);
    }
  };

  const test = async () => {
    if (!draft || busy) return;
    setBusy(true);
    setError(null);
    setTested(null);
    try {
      const result = await api.testAi({
        provider: selected,
        protocol: draft.protocol,
        baseUrl: draft.baseUrl.trim(),
        model: draft.model.trim(),
        thinking: draft.thinking,
        apiKey: draft.apiKey.trim() || undefined,
      });
      apply(result.status, selected);
      setTested(result);
      onChanged?.();
    } catch (error) {
      setError(describeError(error));
    } finally {
      setBusy(false);
    }
  };

  /** Runs a switch between providers; only a real change refreshes open threads. */
  const switchTo = async (
    action: () => Promise<AiTranslationConfig>,
    reset: AiProviderId | null,
  ) => {
    if (busy) return;
    const before = activeId;
    setBusy(true);
    setError(null);
    setTested(null);
    try {
      const status = await action();
      apply(status, reset);
      if (status.active !== before) onChanged?.();
    } catch (error) {
      setError(describeError(error));
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setConfirming(false);
    await switchTo(() => api.clearAi(selected), selected);
  };

  const dirty = Boolean(
    current &&
      draft &&
      (draft.protocol !== current.protocol ||
        draft.baseUrl.trim() !== current.baseUrl ||
        draft.model.trim() !== current.model ||
        draft.thinking !== current.thinking ||
        draft.apiKey.trim().length > 0),
  );
  /** The provider shown is the one translation uses right now. */
  const inUse = Boolean(current?.verified && current.id === activeId);
  // The provider in use has nothing to test until something is changed.
  const canTest = Boolean(
    !busy &&
      !loading &&
      draft &&
      draft.baseUrl.trim() &&
      draft.model.trim() &&
      (!inUse || dirty),
  );
  const anyKey = config?.providers.some((provider) => provider.hasKey) ?? false;
  const statusLabel = activeId
    ? t("settings.ai.statusEnabled")
    : anyKey
      ? t("settings.ai.statusKeySaved")
      : t("settings.ai.statusOff");
  const stateLabel: Record<ProviderState, string> = {
    active: t("settings.ai.inUse"),
    verified: t("settings.ai.verified"),
    key: t("settings.ai.keySavedShort"),
    none: t("settings.ai.notConfigured"),
  };
  // A model the endpoint did not list stays selectable, so the field never
  // shows a value the form does not hold.
  const modelItems = [
    ...(draft && draft.model && !models.includes(draft.model)
      ? [{ value: draft.model, label: draft.model }]
      : []),
    ...models.map((id) => ({ value: id, label: id })),
    { value: MANUAL_MODEL, label: t("settings.ai.manualInput") },
  ];

  return (
    <div
      onKeyDownCapture={(event) => {
        // The app closes the settings window on Escape (App.tsx). While the
        // confirmation is on top, Escape belongs to it.
        if (event.key === "Escape" && confirming) event.stopPropagation();
      }}
    >
      <Glass className="settings-group-glass settings-ai">
        <div className="ai-settings-head">
          <div>
            <h3>{t("settings.ai.title")}</h3>
            <p>{t("settings.ai.hint")}</p>
          </div>
          <span className={`ai-status ${activeId ? "on" : ""}`}>
            <span className="ai-status-dot" />
            {statusLabel}
          </span>
        </div>

        <div className="ai-providers" role="group" aria-label={t("settings.ai.providers")}>
          {AI_PROVIDERS.map((item) => {
            const provider = config?.providers.find((entry) => entry.id === item.id);
            const state: ProviderState = provider ? providerState(provider, activeId) : "none";
            return (
              <button
                key={item.id}
                type="button"
                className={`ai-provider ${selected === item.id ? "selected" : ""}`}
                aria-pressed={selected === item.id}
                onClick={() => select(item.id)}
              >
                <ProviderBadge id={item.id} />
                <span className="ai-provider-text">
                  <span className="ai-provider-name">{t(item.label)}</span>
                  <span className={`ai-provider-state ${state}`}>{stateLabel[state]}</span>
                </span>
              </button>
            );
          })}
        </div>

        {draft ? (
          <>
            <div className="settings-form-grid">
              <label className="settings-field">
                <span>{t("settings.ai.protocol")}</span>
                <Select
                  items={AI_PROTOCOLS.map((item) => ({ value: item.id, label: t(item.label) }))}
                  value={draft.protocol}
                  onValueChange={(value) => edit({ protocol: value as AiProtocol })}
                />
              </label>
              <label className="settings-field">
                <span>{t("settings.ai.thinking")}</span>
                <Select
                  items={AI_THINKING_LEVELS.map((level) => ({
                    value: level,
                    label: t(`translate.thinking.${level}`),
                    // MiniMax's models always think and refuse the switch.
                    disabled: !aiThinkingLevels(selected).includes(level),
                  }))}
                  value={draft.thinking}
                  onValueChange={(value) => edit({ thinking: value as AiThinking })}
                />
              </label>
              <label className="settings-field ai-wide">
                <span>Base URL</span>
                <Input
                  value={draft.baseUrl}
                  onValueChange={(value) => edit({ baseUrl: value })}
                  placeholder="https://api.example.com/v1"
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
              <label className="settings-field ai-wide">
                <span>API Key</span>
                <Input
                  type="password"
                  value={draft.apiKey}
                  onValueChange={(value) => edit({ apiKey: value })}
                  placeholder={
                    current?.hasKey
                      ? t("settings.ai.keySaved", { hint: current.keyHint ?? t("settings.ai.key") })
                      : "sk-..."
                  }
                  spellCheck={false}
                  autoComplete="new-password"
                />
              </label>
              <label className="settings-field ai-wide">
                <span>{t("settings.ai.model")}</span>
                {models.length === 0 ? (
                  <div className="ai-model-row">
                    <Input
                      value={draft.model}
                      onValueChange={(value) => edit({ model: value })}
                      placeholder={t("settings.ai.modelPlaceholder")}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <Button
                      size="sm"
                      icon={<RefreshIcon size={13} />}
                      loading={reading}
                      disabled={busy || !draft.baseUrl.trim()}
                      onClick={() => void readModels()}
                    >
                      {t("settings.ai.readModels")}
                    </Button>
                  </div>
                ) : (
                  <Select
                    items={modelItems}
                    value={draft.model}
                    onValueChange={(value) => {
                      // The last entry flips the field back to free text.
                      if (value === MANUAL_MODEL) {
                        setModels([]);
                        return;
                      }
                      edit({ model: value });
                    }}
                  />
                )}
              </label>
            </div>

            <div className="ai-actions">
              <Button
                variant="filled"
                size="sm"
                loading={busy}
                disabled={!canTest}
                onClick={() => void test()}
              >
                {t("settings.ai.testAndEnable")}
              </Button>
              {current?.verified ? (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void switchTo(() => api.disableAi(selected), null)}
                >
                  {t("settings.ai.disable")}
                </Button>
              ) : null}
              {current?.configured || current?.hasKey ? (
                <Button size="sm" disabled={busy} onClick={() => setConfirming(true)}>
                  {t("settings.ai.clear")}
                </Button>
              ) : null}
              {dirty && current?.verified ? (
                <span className="ai-dirty">{t("settings.ai.dirty")}</span>
              ) : null}
            </div>
          </>
        ) : (
          <p className="field-hint">
            {loading ? t("settings.ai.loading") : t("settings.ai.unavailable")}
          </p>
        )}

        {error ? <div className="form-error">{error}</div> : null}
        {tested ? (
          <div className="ai-test-result">
            <strong>{t("settings.ai.connected")}</strong>
            <span>
              {t(aiProviderPreset(tested.provider).label)} · {tested.model} · {tested.latencyMs} ms
            </span>
            <code>{tested.sample}</code>
          </div>
        ) : null}

        <p className="field-hint">
          <Trans i18nKey="settings.ai.guide" components={{ code: <code /> }} />
        </p>
      </Glass>

      <Dialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open) setConfirming(false);
        }}
        title={t("settings.ai.clearConfirm", { provider: t(preset.label) })}
        actions={
          <>
            <Button size="sm" onClick={() => setConfirming(false)}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" destructive onClick={() => void clear()}>
              {t("settings.ai.clear")}
            </Button>
          </>
        }
      />
    </div>
  );
}
