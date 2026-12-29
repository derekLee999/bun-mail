// Translation targets shared by the Bun API and the React UI.
//
// The public codes are the ones stored in localStorage and sent to the API.
// Google uses a slightly different spelling for the Chinese variants, so the
// mapping lives here rather than in either side alone.

export type TranslateTarget =
  | "zh-Hans"
  | "zh-Hant"
  | "en"
  | "ja"
  | "ko"
  | "fr"
  | "de"
  | "es";

/** HTML segments keep their inline tags; text segments are plain strings. */
export type TranslateFormat = "html" | "text";

export interface TranslateTargetOption {
  code: TranslateTarget;
  /** i18n key of the short name shown in the reader tooltip and settings. */
  label: string;
  /** Name used by Google's web endpoint. */
  google: string;
}

export const TRANSLATE_TARGETS: readonly TranslateTargetOption[] = [
  { code: "zh-Hans", label: "translate.targets.zh-Hans", google: "zh-CN" },
  { code: "zh-Hant", label: "translate.targets.zh-Hant", google: "zh-TW" },
  { code: "en", label: "translate.targets.en", google: "en" },
  { code: "ja", label: "translate.targets.ja", google: "ja" },
  { code: "ko", label: "translate.targets.ko", google: "ko" },
  { code: "fr", label: "translate.targets.fr", google: "fr" },
  { code: "de", label: "translate.targets.de", google: "de" },
  { code: "es", label: "translate.targets.es", google: "es" },
] as const;

export function isTranslateTarget(value: unknown): value is TranslateTarget {
  return TRANSLATE_TARGETS.some((target) => target.code === value);
}

export function googleCode(target: TranslateTarget): string {
  return TRANSLATE_TARGETS.find((item) => item.code === target)?.google ?? target;
}

/** i18n key of the target's name; `t()` it in the UI. */
export function targetLabelKey(target: TranslateTarget): string {
  return TRANSLATE_TARGETS.find((item) => item.code === target)?.label ?? target;
}

export function targetBase(target: TranslateTarget): string {
  return target.split("-")[0];
}

/**
 * Map a BCP-47 locale (navigator.language, Locale.preferredLanguages) to one
 * of the targets above. Unknown locales return null.
 */
export function targetForLocale(locale: string): TranslateTarget | null {
  const value = locale.trim().toLowerCase();
  if (!value) return null;
  if (value.startsWith("zh")) {
    return /(?:hant|tw|hk|mo)/.test(value) ? "zh-Hant" : "zh-Hans";
  }
  if (value.startsWith("en")) return "en";
  if (value.startsWith("ja")) return "ja";
  if (value.startsWith("ko")) return "ko";
  if (value.startsWith("fr")) return "fr";
  if (value.startsWith("de")) return "de";
  if (value.startsWith("es")) return "es";
  return null;
}

/**
 * The first preferred language other than English, falling back to English.
 * A Mac set to [中文, English] translates to Chinese, while an English-only
 * Mac translates to English.
 */
export function defaultTranslateTarget(preferred: readonly string[]): TranslateTarget {
  const mapped = preferred
    .map(targetForLocale)
    .filter((target): target is TranslateTarget => target !== null);
  return mapped.find((target) => target !== "en") ?? mapped[0] ?? "en";
}
// ---------------------------------------------------------------- AI provider

export type AiProtocol = "openai-chat" | "openai-responses" | "anthropic";

export interface AiProtocolOption {
  id: AiProtocol;
  /** i18n key, e.g. `translate.protocols.openai-chat`. */
  label: string;
}

export const AI_PROTOCOLS: readonly AiProtocolOption[] = [
  { id: "openai-chat", label: "translate.protocols.openai-chat" },
  { id: "openai-responses", label: "translate.protocols.openai-responses" },
  { id: "anthropic", label: "translate.protocols.anthropic" },
] as const;

export function isAiProtocol(value: unknown): value is AiProtocol {
  return AI_PROTOCOLS.some((item) => item.id === value);
}

/** i18n key of the protocol's name; `t()` it in the UI. */
export function aiProtocolLabelKey(protocol: AiProtocol): string {
  return AI_PROTOCOLS.find((item) => item.id === protocol)?.label ?? protocol;
}

/**
 * How much the model may think before it answers. `off` asks for no thinking
 * at all; `low` asks for the shortest thinking the endpoint offers, for models
 * that cannot switch it off.
 */
export type AiThinking = "off" | "low";

export const AI_THINKING_LEVELS: readonly AiThinking[] = ["off", "low"];

export function isAiThinking(value: unknown): value is AiThinking {
  return AI_THINKING_LEVELS.includes(value as AiThinking);
}

/** The three slots the settings window offers: two presets and one free-form. */
export type AiProviderId = "deepseek" | "minimax" | "custom";

export interface AiProviderPreset {
  id: AiProviderId;
  /** i18n key of the provider's name. */
  label: string;
  /** null: nothing is pre-filled, the user fills protocol, model and URL in. */
  protocol: AiProtocol | null;
  baseUrl: string;
  model: string;
  thinking: AiThinking;
}

/**
 * Clicking a preset fills the form with these values, so only the API key is
 * left to type. Every slot keeps its own configuration and its own key.
 */
export const AI_PROVIDERS: readonly AiProviderPreset[] = [
  {
    id: "deepseek",
    label: "translate.providers.deepseek",
    protocol: "openai-chat",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-flash",
    thinking: "off",
  },
  {
    id: "minimax",
    label: "translate.providers.minimax",
    protocol: "anthropic",
    // MiniMax's Anthropic-compatible endpoint; its models always think, so
    // the slot asks for the lowest depth instead of switching thinking off.
    baseUrl: "https://api.minimax.cn/anthropic",
    model: "MiniMax-M3.1-Flash",
    thinking: "low",
  },
  {
    id: "custom",
    label: "translate.providers.custom",
    protocol: null,
    baseUrl: "",
    model: "",
    thinking: "off",
  },
] as const;

export function isAiProviderId(value: unknown): value is AiProviderId {
  return AI_PROVIDERS.some((item) => item.id === value);
}

export function aiProviderPreset(id: AiProviderId): AiProviderPreset {
  const preset = AI_PROVIDERS.find((item) => item.id === id);
  if (!preset) throw new Error(`Unknown AI provider: ${id}`);
  return preset;
}

/** The thinking modes a slot's endpoint takes; MiniMax's models always think. */
export function aiThinkingLevels(id: AiProviderId): readonly AiThinking[] {
  return id === "minimax" ? ["low"] : AI_THINKING_LEVELS;
}

/** One provider as the settings UI sees it. Never contains the key. */
export interface AiProviderStatus {
  id: AiProviderId;
  protocol: AiProtocol;
  baseUrl: string;
  model: string;
  thinking: AiThinking;
  /** True once this slot has a configuration of its own saved. */
  configured: boolean;
  /** Only true after a successful test and while a key is stored. */
  verified: boolean;
  hasKey: boolean;
  /** e.g. `sk-…abcd`, enough to recognize the key without revealing it. */
  keyHint?: string;
}

/** Every provider slot, and the one translation uses. */
export interface AiTranslationConfig {
  /** The provider translation calls; null while none is enabled. */
  active: AiProviderId | null;
  providers: AiProviderStatus[];
}

export interface AiConfigInput {
  provider: AiProviderId;
  protocol: AiProtocol;
  baseUrl: string;
  model: string;
  thinking: AiThinking;
  /** Omit or leave empty to keep the key already stored in Keychain. */
  apiKey?: string;
}

/** What the form has when it asks an endpoint which models it offers. */
export interface AiModelListInput {
  provider: AiProviderId;
  protocol: AiProtocol;
  baseUrl: string;
  /** Omit or leave empty to use the key already stored for the provider. */
  apiKey?: string;
}

export interface AiTestResult {
  status: AiTranslationConfig;
  provider: AiProviderId;
  model: string;
  latencyMs: number;
  /** A short translated sample, useful for confirming the model really ran. */
  sample: string;
}

/** Selected text that the AI is asked to explain in the mail's context. */
export interface AiExplainInput {
  text: string;
  target: TranslateTarget;
  /** The sentence or paragraph around the selection, for disambiguation. */
  context?: string;
  /** The thread subject; useful when the selection is a name or a title. */
  subject?: string;
}

/**
 * What the reader shows in its floating explanation card. Empty optional
 * fields are left out rather than filled with placeholder text.
 */
export interface AiSelectionExplanation {
  /** Dictionary or base form when the selection is an inflected word. */
  term?: string;
  /** A short translation into the target language, when one is useful. */
  translation?: string;
  /** What the selection means in this specific mail. */
  meaning: string;
  /** Up to three short notes about nuance, tone or background. */
  notes: string[];
}

/** Language name used inside the translation prompt. */
export function targetLanguageName(target: TranslateTarget): string {
  switch (target) {
    case "zh-Hans":
      return "Simplified Chinese (zh-Hans)";
    case "zh-Hant":
      return "Traditional Chinese (zh-Hant)";
    case "en":
      return "English";
    case "ja":
      return "Japanese";
    case "ko":
      return "Korean";
    case "fr":
      return "French";
    case "de":
      return "German";
    case "es":
      return "Spanish";
  }
}
