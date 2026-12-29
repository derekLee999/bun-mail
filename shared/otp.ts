// One-time codes (验证码 / verification codes) live in mail that also carries
// order numbers, phone numbers and amounts. This module is the single place
// that decides which number in a mail is the code, and how sure it is. It is
// pure so both the sidecar (at index time) and the UI can call it, and so the
// rules can be tested against fixtures instead of a live mailbox.

/** Confidence levels stored on a message; 0 means "no code found". */
export const OTP_NONE = 0;
export const OTP_LOW = 1;
export const OTP_MEDIUM = 2;
export const OTP_HIGH = 3;

/**
 * A code is only worth offering while it can still be typed in. Codes expire
 * within minutes, so a chip on yesterday's mail is noise.
 */
export const OTP_FRESH_MS = 60 * 60 * 1000;

/** Shown on its own line, or right behind its keyword. */
export interface OtpDetection {
  /** The code as it should be copied: no spaces, original case. */
  code: string;
  confidence: number;
  /** Every candidate that scored, strongest first; kept for the tests. */
  candidates: OtpCandidate[];
}

export interface OtpCandidate {
  code: string;
  score: number;
  reasons: string[];
}

const CN_KEYWORDS = [
  "验证码",
  "校验码",
  "效验码",
  "动态码",
  "动态密码",
  "确认码",
  "安全码",
  "激活码",
  "登录码",
  "登录验证",
  "身份验证",
  "短信验证",
  "一次性密码",
  "一次性口令",
  "令牌验证码",
  "令牌代码",
  "认证码",
];

const EN_KEYWORDS = [
  "verification code",
  "verify code",
  "security code",
  "one time code",
  "one-time code",
  "one time password",
  "one-time password",
  "one time passcode",
  "one-time passcode",
  "confirmation code",
  "authentication code",
  "sign-in code",
  "sign in code",
  "login code",
  "access code",
  "temporary code",
  "verification number",
  "otp",
  "passcode",
  "2fa",
  "two-factor",
  "two factor",
  "verify your email",
  "your code",
  "is your",
];

// A handful of other languages, cheap to extend one word at a time.
const OTHER_KEYWORDS = [
  "code de vérification",
  "code de confirmation",
  "bestätigungscode",
  "verifizierungscode",
  "código de verificación",
  "código de confirmación",
  "認証コード",
  "確認コード",
  "인증번호",
  "인증 코드",
  "код подтверждения",
  "doğrulama kodu",
  "codice di verifica",
  "código de verificação",
];

const KEYWORDS = [...CN_KEYWORDS, ...EN_KEYWORDS, ...OTHER_KEYWORDS];

/**
 * Numbers that mean something else. They only count against a candidate when
 * they sit close to it, and never against a number that hugs its own keyword.
 */
const NEGATIVE_WORDS = [
  "订单号",
  "订单",
  "单号",
  "运单",
  "快递",
  "物流",
  "发票",
  "金额",
  "价格",
  "优惠",
  "折扣",
  "积分",
  "余额",
  "电话",
  "手机",
  "客服",
  "邮编",
  "分机",
  "座位",
  "门牌",
  "邀请码",
  "优惠码",
  "取件码",
  "活动编号",
  "order",
  "tracking",
  "invoice",
  "amount",
  "total",
  "price",
  "tel",
  "phone",
  "mobile",
  "extension",
  "seat",
  "zip",
  "postal",
  "card ending",
  "reference",
  "ticket",
  "support",
];

/**
 * All-caps words that are not codes. A letters-only code has to look unlike
 * anything a mail shouts in its subject line.
 */
const LETTER_STOPWORDS = new Set([
  "VERIFY",
  "EMAIL",
  "ACCOUNT",
  "LOGIN",
  "SIGNIN",
  "GOOGLE",
  "APPLE",
  "STEAM",
  "AMAZON",
  "GITHUB",
  "GRAVATAR",
  "MICROSOFT",
  "PAYPAL",
  "NOTICE",
  "URGENT",
  "SECURITY",
  "PASSWORD",
  "CODE",
  "PLEASE",
  "HELLO",
  "THANKS",
  "BELOW",
  "CLICK",
  "HERE",
  "ACCESS",
  "PRIVACY",
  "TERMS",
  "POLICY",
  "SUPPORT",
  "DEVICE",
  "BROWSER",
]);

/** Full-width digits and letters are common in Chinese transactional mail. */
function normalizeWidth(text: string): string {
  return text
    .replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[Ａ-Ｚａ-ｚ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[\u00a0\u3000]/g, " ")
    // Invisible separators can sit inside a code in HTML mail; drop them
    // before the shape is read, or `KKAGLQ` becomes two tokens.
    .replace(/[\u200b-\u200d\ufeff]/g, "");
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
}

/**
 * HTML to text, keeping the line breaks a code usually sits between. The
 * snippet the mail list already has was flattened by `stripHtml`, so a body
 * has to be read here to see that a number stood on its own line.
 */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|td|th|tr|h[1-6]|li|table|section|article|header|footer)>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * `K K A G L Q` is one code that HTML renders with letter-spacing, and
 * `1 2 3 4 5 6` is the same for digits. Collapse those runs before scanning;
 * ordinary prose never has five single characters separated by spaces.
 */
function collapseSpacedRuns(text: string): string {
  return text
    .replace(/\b(?:[A-Za-z]\s+){2,}[A-Za-z]\b/g, (match) => match.replace(/\s+/g, ""))
    .replace(/(?<!\d)(?:\d\s+){3,}\d(?!\d)/g, (match) => match.replace(/\s+/g, ""));
}

interface Span {
  code: string;
  start: number;
  end: number;
  kind: "digits" | "alnum" | "letters";
}

function collectSpans(text: string): Span[] {
  const spans: Span[] = [];

  // Digit runs, including the `123 456` / `123-456` shapes that arrive from
  // &nbsp; and from services that group the code for readability.
  for (const match of text.matchAll(/(?<![0-9A-Za-z])(\d{1,12}(?:[ -]\d{1,12}){0,2})(?![0-9A-Za-z])/g)) {
    const raw = match[1].trim();
    // A date reads exactly like a grouped code (`2025-12-16` is eight
    // digits) and sits in the same mail, so it has to be dropped first or it
    // ties with the real code and the whole mail is given up as ambiguous.
    if (/^(?:19|20)\d{2}[-/.]\d{1,2}(?:[-/.]\d{1,2})?$/.test(raw)) continue;
    // A year range in a footer: `2009-2025`.
    if (/^(?:19|20)\d{2}[-–—](?:19|20)\d{2}$/.test(raw)) continue;
    if (/^\d{1,2}[-/.]\d{1,2}[-/.](?:19|20)\d{2}$/.test(raw)) continue;
    const digits = raw.replace(/[ -]/g, "");
    if (digits.length < 4 || digits.length > 12) continue;
    spans.push({
      code: match[1],
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
      kind: "digits",
    });
  }

  // Mixed codes such as `A1B2C3`, `G-739104` or `35VWX`.
  for (const match of text.matchAll(/(?<![A-Za-z0-9])((?:[A-Za-z0-9]{1,4}-)?[A-Za-z0-9]{3,9})(?![A-Za-z0-9])/g)) {
    const token = match[1];
    const letters = /[A-Za-z]/.test(token);
    const digits = /\d/.test(token);
    if (!letters || !digits) continue;
    const body = token.replace(/-/g, "");
    if (body.length < 4 || body.length > 9) continue;
    spans.push({
      code: token,
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
      kind: "alnum",
    });
  }

  // Letters-only codes (`KKAGLQ`). Only all-caps, so ordinary words never
  // qualify, and the scoring still has to find a keyword next to them.
  for (const match of text.matchAll(/(?<![A-Za-z0-9])([A-Z]{5,8})(?![A-Za-z0-9])/g)) {
    const token = match[1];
    if (LETTER_STOPWORDS.has(token)) continue;
    spans.push({
      code: token,
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
      kind: "letters",
    });
  }

  // A grouped match and its parts both land here; keep the widest one.
  const sorted = [...spans].sort((a, b) => b.end - b.start - (a.end - a.start));
  const kept: Span[] = [];
  for (const span of sorted) {
    if (kept.some((other) => span.start >= other.start && span.end <= other.end)) continue;
    kept.push(span);
  }
  return kept;
}

function insideLink(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 80), start);
  // Inside a URL, or the local part of an address: `sender.tag@example.com`
  // is a mailbox, not a code, and addresses sit in signatures and receipts.
  if (/https?:\/\/[^\s]*$/.test(before) || /[^\s@]@$/.test(before)) return true;
  if (text[end] === "@") return true;
  // `web01.1yunti.com` puts a dotted identifier next to the wording. A dot
  // that ends a sentence does not count, so only a dot between two
  // alphanumerics marks a host name.
  const dottedAfter = text[end] === "." && /[A-Za-z0-9]/.test(text[end + 1] ?? "");
  const dottedBefore = text[start - 1] === "." && /[A-Za-z0-9]/.test(text[start - 2] ?? "");
  return dottedAfter || dottedBefore;
}

interface NegativeHit {
  word: string;
  /** Characters between the word and the number; smaller means closer. */
  gap: number;
  /** `before` labels the number ("Order ID: 01…"), `after` just mentions it. */
  side: "before" | "after";
}

function negativeNear(text: string, start: number, end: number): NegativeHit | null {
  const from = Math.max(0, start - 24);
  const before = text.slice(from, start).toLowerCase();
  const after = text.slice(end, Math.min(text.length, end + 12)).toLowerCase();
  let best: NegativeHit | null = null;
  for (const word of NEGATIVE_WORDS) {
    const at = before.lastIndexOf(word);
    if (at >= 0) {
      const gap = start - (from + at + word.length);
      if (!best || gap < best.gap) best = { word, gap, side: "before" };
    }
    const afterAt = after.indexOf(word);
    if (afterAt >= 0) {
      if (!best || afterAt < best.gap) best = { word, gap: afterAt, side: "after" };
    }
  }
  return best;
}

/**
 * Punctuation ignored when deciding what else shares a candidate's line.
 * The general check keeps its original set so numeric candidates score as
 * they always did; letters also drop typographic quotes (`“ABCDEF”`).
 */
const ALONE_PUNCTUATION = /[\s:：\-—·【】\[\]()（）「」"'"'<>。，,.!！?？]/g;
const LETTERS_PUNCTUATION = /[\s:：\-—·【】\[\]()（）「」"'“”‘’<>。，,.!！?？]/g;

/** The line around a candidate, and that line without the candidate or punctuation. */
function lineParts(
  text: string,
  start: number,
  end: number,
  punctuation: RegExp,
): { line: string; rest: string } {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const lineEndRaw = text.indexOf("\n", end);
  const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw;
  const line = text.slice(lineStart, lineEnd);
  const rest = line
    .replace(text.slice(start, end), "")
    .replace(punctuation, "");
  return { line, rest };
}

/** The candidate fills its line on its own, give or take a label. */
function standsAlone(text: string, start: number, end: number): boolean {
  const { line, rest } = lineParts(text, start, end, ALONE_PUNCTUATION);
  if (!line.trim()) return false;
  return rest.length <= 3 && line.replace(/\s/g, "").length <= 24;
}

/**
 * Letters-only tokens show up in running text much more than numbers do: in
 * `天机 TIANJI`, the Latin word is the brand next to its Chinese name, not a
 * code. A letters candidate may keep the ordinary "alone" credit only when
 * the line holds nothing beyond the token and, optionally, its keyword label
 * (`验证码 ABCDEF`). Other words on the line mean the token is part of a name.
 */
function lettersStandalone(text: string, start: number, end: number): boolean {
  const { rest } = lineParts(text, start, end, LETTERS_PUNCTUATION);
  if (!rest) return true;
  const lower = rest.toLowerCase();
  return KEYWORDS.some((word) => lower.includes(word));
}

const ASCII_WORD = /^[a-z0-9 .-]+$/;

/**
 * Every place a keyword starts. Latin keywords have to be whole words:
 * `TOTP`, `adopt` and `prototype` must not count as "otp", or every release
 * note that mentions TOTP reads like a code mail.
 */
function keywordHits(lower: string, word: string): number[] {
  const latin = ASCII_WORD.test(word);
  const hits: number[] = [];
  let from = 0;
  for (;;) {
    const at = lower.indexOf(word, from);
    if (at < 0) break;
    from = at + word.length;
    if (latin) {
      const before = lower[at - 1] ?? " ";
      const after = lower[from] ?? " ";
      if (/[a-z0-9]/.test(before) || /[a-z0-9]/.test(after)) continue;
    }
    hits.push(at);
  }
  return hits;
}

function nearestKeyword(
  text: string,
  start: number,
  end: number,
): { gap: number; word: string; side: "before" | "after" } | null {
  const lower = text.toLowerCase();
  let best: { gap: number; word: string; side: "before" | "after" } | null = null;
  for (const word of KEYWORDS) {
    for (const at of keywordHits(lower, word)) {
      const keywordEnd = at + word.length;
      const before = start >= keywordEnd;
      const gap = before ? start - keywordEnd : at - end;
      if (gap < 0) continue;
      if (!best || gap < best.gap) best = { gap, word, side: before ? "before" : "after" };
    }
  }
  return best;
}

/** Whether the text carries any token a code could be read out of. */
export function hasOtpShape(text: string): boolean {
  return collectSpans(collapseSpacedRuns(normalizeWidth(text))).length > 0;
}

/** Whether the mail talks like a code-carrying message at all. */
export function looksLikeOtpMail(subject: string, body: string): boolean {
  const text = `${normalizeWidth(subject)}\n${normalizeWidth(body)}`.toLowerCase();
  return KEYWORDS.some((word) => text.includes(word));
}

export interface DetectInput {
  subject: string;
  /** Plain text or HTML of the message body; empty when only the list snippet exists. */
  text?: string | null;
  html?: string | null;
  /**
   * Sender address. A letters-only "code" that is really the brand (`EEVPN`
   * from eevpn.com) shows up in the header right next to the wording.
   */
  fromAddress?: string | null;
  /**
   * Re-read with the letters-only rule as it was before v2. The one-time
   * rules refresh uses this to tell a code the old rules produced (safe to
   * clear) from one the model found, which the rules never saw.
   */
  legacyLetterStandalone?: boolean;
}

/**
 * Pick the one code a mail carries. Returns null when nothing scores, when the
 * mail has no code-ish wording, or when two candidates are too close to call:
 * a wrong code that copies cleanly is worse than no chip at all.
 */
export function detectOtp(input: DetectInput): OtpDetection | null {
  const subject = normalizeWidth(input.subject ?? "");
  const bodySource = input.text?.trim()
    ? normalizeWidth(decodeEntities(input.text))
    : input.html?.trim()
      ? normalizeWidth(htmlToText(input.html))
      : "";
  const body = bodySource ? collapseSpacedRuns(bodySource) : "";
  const text = `${collapseSpacedRuns(subject)}\n${body}`;
  const subjectCollapsed = collapseSpacedRuns(subject);
  const domainLabels = (input.fromAddress ?? "")
    .toLowerCase()
    .split("@")[1]
    ?.split(".") ?? [];

  const candidates: OtpCandidate[] = [];
  let sawKeyword = false;

  for (const span of collectSpans(text)) {
    if (insideLink(text, span.start, span.end)) continue;

    const reasons: string[] = [];
    let score = 0;
    const near = nearestKeyword(text, span.start, span.end);
    // No word about a code anywhere near this number: it is an id, a version,
    // a price or a repo name, however code-shaped it looks.
    if (!near || near.gap > 300) continue;
    sawKeyword = true;

    const negative = negativeNear(text, span.start, span.end);
    // A number that sits right behind its own keyword is the code, even when
    // the rest of the sentence mentions a phone number or an amount — unless
    // a labelling word sits between the two ("Order ID: 01-…").
    // A word after the number only mentions it ("验证码 630581，客服电话…"),
    // so it loses to a keyword the number hugs. A word before the number can
    // label it ("Order ID: 01…"), and then only a closer keyword saves it.
    const negWins =
      negative &&
      (negative.side === "before" ? !(near.side === "before" && near.gap < negative.gap) : near.gap > 20);
    if (negative && negWins) {
      score -= 3.5;
      reasons.push(`neg:${negative.word}`);
    }

    const digitsOnly = span.code.replace(/[^0-9]/g, "");
    // Nine digits or more is a phone number, an order id or a tracking
    // number in almost every mail; only a run that hugs the keyword counts.
    if (span.kind === "digits" && digitsOnly.length > 8 && near.gap > 40) continue;
    if (span.kind === "digits") {
      if (/^(19|20)\d{2}$/.test(digitsOnly)) {
        score -= 2;
        reasons.push("year");
      }
      if (/^(\d)\1+$/.test(digitsOnly)) {
        score -= 2;
        reasons.push("repeated");
      }
    }

    {
      if (near.gap <= 40) {
        score += 3;
        reasons.push(`kw:${near.word}`);
      } else if (near.gap <= 120) {
        score += 2;
        reasons.push(`kw:${near.word}~`);
      } else if (near.gap <= 300) {
        score += 1;
        reasons.push(`kw:${near.word}~~`);
      }
    }

    let standalone = standsAlone(text, span.start, span.end);
    // `alone` says the number-filled line is only a label and a value. For a
    // letters-only candidate it must not also accept a brand line such as
    // `天机 TIANJI`: the Latin word there is the sender's name.
    if (
      span.kind === "letters" &&
      standalone &&
      !input.legacyLetterStandalone &&
      !lettersStandalone(text, span.start, span.end)
    ) {
      standalone = false;
    }
    if (standalone) {
      score += 2;
      reasons.push("alone");
    }
    if (/[:：=]\s*$/.test(text.slice(Math.max(0, span.start - 3), span.start))) {
      score += 1;
      reasons.push("colon");
    }
    if (/[【「"'《<[]/.test(text[span.start - 1] ?? "")) {
      score += 1;
      reasons.push("quoted");
    }
    if (span.kind === "alnum" && !/[A-Z]/.test(span.code) && /[a-z]/.test(span.code)) {
      if (near.gap > 20) continue;
      reasons.push("lowercase right after keyword");
    }
    const inSubject = subjectCollapsed.includes(span.code);
    if (inSubject) {
      score += 2;
      reasons.push("subject");
    }
    const length = span.code.replace(/[^0-9A-Za-z]/g, "").length;
    if (length >= 5 && length <= 8) {
      score += 0.5;
      reasons.push("length");
    }

    if (span.kind === "letters") {
      // The sender's own name in the header is not a code.
      if (domainLabels.includes(span.code.toLowerCase())) continue;
      // `EEVPN邮箱验证码` is a brand glued to the wording; a code is a
      // separate token, so a zero-width gap means this is part of a word.
      if (near.gap === 0) continue;
      // Letters carry no check digit and read like words, so demand a shape:
      // alone on its line, quoted, labelled, or opening the subject.
      const opensSubject =
        inSubject && new RegExp(`^${span.code}\\b`).test(subjectCollapsed.trim());
      if (!standalone && !opensSubject && !reasons.includes("quoted") && !reasons.includes("colon")) {
        continue;
      }
    }

    candidates.push({ code: span.code, score, reasons });
  }

  if (!candidates.length || !sawKeyword) return null;

  // The same code mentioned twice is one candidate, not an ambiguity.
  const byCode = new Map<string, OtpCandidate>();
  for (const candidate of candidates) {
    const key = candidate.code.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
    const existing = byCode.get(key);
    if (!existing || candidate.score > existing.score) byCode.set(key, candidate);
  }
  const ranked = [...byCode.values()].sort((a, b) => b.score - a.score);
  let best = ranked[0];
  const runnerUp = ranked[1];
  if (runnerUp && best.score - runnerUp.score < 1) {
    // `Your DWZLA security code is 886904`: the brand sits next to the wording
    // and scores almost as high. Between a word and a number, the number is
    // the code; between two numbers the mail really is ambiguous.
    const lettersOnly = (code: string) => /^[A-Za-z]+$/.test(code);
    const numberish = (code: string) => /\d/.test(code);
    const preferred =
      lettersOnly(best.code) && numberish(runnerUp.code)
        ? runnerUp
        : numberish(best.code) && lettersOnly(runnerUp.code)
          ? best
          : null;
    if (!preferred || preferred.score < 3.5) return null;
    best = preferred;
  }

  const confidence = best.score >= 5 ? OTP_HIGH : best.score >= 3.5 ? OTP_MEDIUM : OTP_NONE;
  if (confidence === OTP_NONE) return null;

  return {
    code: best.code.replace(/[^0-9A-Za-z-]/g, ""),
    confidence,
    candidates: ranked,
  };
}

/**
 * Same sender, same kind of mail. Codes change between messages, so any run of
 * four or more capitals or digits is folded away before comparing: dismissing
 * one Gravatar code must silence the next one too.
 */
export function otpFingerprint(fromAddress: string | null | undefined, subject: string): string {
  const address = (fromAddress ?? "").trim().toLowerCase();
  const shape = (subject ?? "")
    .replace(/^(?:(?:re|fwd?|fw)\s*:\s*)+/gi, "")
    .replace(/[A-Z0-9]{4,}/g, "#")
    .replace(/#+/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 120);
  return `${address}#${shape}`;
}

/** Whether a mail is recent enough for its code to still be worth showing. */
export function isOtpFresh(date: string | number | null | undefined, now = Date.now()): boolean {
  if (date === null || date === undefined || date === "") return false;
  const at = typeof date === "number" ? date : Date.parse(date);
  if (!Number.isFinite(at)) return false;
  return now - at <= OTP_FRESH_MS;
}
