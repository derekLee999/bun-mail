import type { ThreadDetail } from "@shared/types";
import { targetBase, type TranslateTarget } from "@shared/translate";

export interface DetectedLanguage {
  /** A coarse language code: zh, en, ja, ko, fr, de, es, ru, ar, th, hi. */
  code: string;
  /** Share of letters written in the dominant script, from 0 to 1. */
  confidence: number;
}

const LETTER = /\p{L}/u;
const LETTERS = /\p{L}/gu;

const SCRIPT_PATTERNS = {
  han: /\p{Script=Han}/gu,
  latin: /\p{Script=Latin}/gu,
  kana: /[\p{Script=Hiragana}\p{Script=Katakana}]/gu,
  hangul: /\p{Script=Hangul}/gu,
  cyrillic: /\p{Script=Cyrillic}/gu,
  arabic: /\p{Script=Arabic}/gu,
  thai: /\p{Script=Thai}/gu,
  devanagari: /\p{Script=Devanagari}/gu,
} as const;

// Characters that only appear in one of the two Chinese written forms. A
// handful of distinctive characters is enough to tell a Traditional mail
// from a Simplified one; we do not try to be a full conversion table.
const SIMPLIFIED_MARKERS = new Set(
  "这为说时会后发里与学爱门关听买卖车马鸟鱼龙云电话语读写书见现问题个们来对无样过还进种应头长间儿几动务员风飞机场产学业实际线网络软体统计划认证书码邮录图视频乐兴".split(
    "",
  ),
);
const TRADITIONAL_MARKERS = new Set(
  "這為說時會後發裡與學愛門關聽買賣車馬鳥魚龍雲電話語讀寫書見現問題個們來對無樣過還進種應頭長間兒幾動務員風飛機場產學業實際線網絡軟體統計劃認證書碼郵錄圖視頻樂興".split(
    "",
  ),
);

const LATIN_STOPWORDS: Record<string, string[]> = {
  fr: ["le", "la", "les", "des", "une", "est", "dans", "pour", "avec", "sur", "pas", "que", "qui", "vous", "nous", "votre", "et"],
  de: ["der", "die", "das", "und", "ist", "nicht", "ein", "eine", "mit", "für", "auf", "sich", "den", "dem", "des", "von", "zu"],
  es: ["el", "la", "los", "las", "una", "es", "por", "con", "para", "que", "del", "se", "su", "sus", "como", "más"],
};

function count(text: string, pattern: RegExp): number {
  pattern.lastIndex = 0;
  return text.match(pattern)?.length ?? 0;
}

function latinGuess(text: string): string | null {
  const words = text.toLowerCase().match(/\p{Script=Latin}+/gu) ?? [];
  if (words.length < 5) return null;
  let best: { code: string; hits: number } | null = null;
  for (const [code, stopwords] of Object.entries(LATIN_STOPWORDS)) {
    const set = new Set(stopwords);
    const hits = words.filter((word) => set.has(word)).length;
    if (hits >= 3 && hits / words.length >= 0.08 && (!best || hits > best.hits)) {
      best = { code, hits };
    }
  }
  return best?.code ?? null;
}

/** Coarse, offline language detection. No network and no model required. */
export function detectLanguage(text: string): DetectedLanguage | null {
  const letters = text.match(LETTERS)?.length ?? 0;
  if (letters === 0) return null;

  const han = count(text, SCRIPT_PATTERNS.han);
  const latin = count(text, SCRIPT_PATTERNS.latin);
  const kana = count(text, SCRIPT_PATTERNS.kana);
  const hangul = count(text, SCRIPT_PATTERNS.hangul);
  const cyrillic = count(text, SCRIPT_PATTERNS.cyrillic);
  const arabic = count(text, SCRIPT_PATTERNS.arabic);
  const thai = count(text, SCRIPT_PATTERNS.thai);
  const devanagari = count(text, SCRIPT_PATTERNS.devanagari);

  if (kana / letters > 0.05) return { code: "ja", confidence: (kana + han) / letters };
  if (hangul / letters > 0.2) return { code: "ko", confidence: hangul / letters };
  if (han / letters > 0.4) return { code: "zh", confidence: han / letters };
  if (latin / letters > 0.4) {
    return { code: latinGuess(text) ?? "en", confidence: latin / letters };
  }

  const scripts: Array<[string, number]> = [
    ["ru", cyrillic],
    ["ar", arabic],
    ["th", thai],
    ["hi", devanagari],
    ["zh", han],
    ["en", latin],
  ];
  scripts.sort((a, b) => b[1] - a[1]);
  const [code, top] = scripts[0];
  if (!top) return null;
  return { code, confidence: top / letters };
}

function chineseVariant(text: string, target: TranslateTarget): "simplified" | "traditional" | null {
  let simplified = 0;
  let traditional = 0;
  for (const character of text) {
    if (SIMPLIFIED_MARKERS.has(character)) simplified += 1;
    else if (TRADITIONAL_MARKERS.has(character)) traditional += 1;
  }
  if (simplified === traditional) return null;
  const variant = simplified > traditional ? "simplified" : "traditional";
  if (variant === "simplified" && target === "zh-Hant") return variant;
  if (variant === "traditional" && target === "zh-Hans") return variant;
  return null;
}

/**
 * Should `text` be translated into `target`? This is the same question Fog
 * asks before it offers a translation: no letters means no, a confident
 * match means no, and anything uncertain or in another language means yes.
 */
export function needsTranslation(
  text: string,
  target: TranslateTarget,
  minLetters = 1,
): boolean {
  const letters = text.match(LETTERS)?.length ?? 0;
  if (letters < Math.max(1, minLetters)) return false;
  if (!LETTER.test(text)) return false;

  const detected = detectLanguage(text);
  if (!detected) return false;
  if (detected.confidence < 0.5) return true;

  if (detected.code === "zh" && targetBase(target) === "zh") {
    return chineseVariant(text, target) !== null;
  }
  return detected.code !== targetBase(target);
}

/**
 * The reader decides whether to show its translate button from the subjects
 * and snippets already in the thread, exactly before the body is fetched.
 * Fog does the same, which is why the button appears immediately.
 */
export function threadNeedsTranslation(
  detail: ThreadDetail,
  target: TranslateTarget,
): boolean {
  const text = detail.messages
    .map((message) => `${message.subject}\n${message.snippet}`)
    .join("\n")
    .slice(0, 4_000);
  return needsTranslation(text, target, 4);
}