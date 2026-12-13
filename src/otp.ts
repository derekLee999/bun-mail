// Sidecar glue for one-time codes: the AI second opinion and the "this is not
// a code" list. The reading itself lives in `shared/otp.ts` so the UI and the
// tests use exactly the same rules.

import { OTP_MEDIUM, hasOtpShape, htmlToText, looksLikeOtpMail, otpFingerprint } from "../shared/otp.ts";
import {
  dismissOtpFingerprint,
  getMessageBody,
  getMessageRow,
  isOtpDismissed,
  setMessageOtp,
} from "./db/repo.ts";
import { AppError } from "./errors.ts";
import { extractOtpWithAi } from "./translate/ai.ts";

/** Keep a burst of new mail from opening one request per message. */
const MAX_AI_IN_FLIGHT = 2;
let aiInFlight = 0;

/** How much of a mail is worth sending to the model. */
const MAX_AI_INPUT_CHARS = 2_400;

/**
 * Only mail that shows at least one code-shaped token and stays short is worth
 * asking a model about; a newsletter always fails the first test.
 */
export function worthAiLookup(subject: string, text: string): boolean {
  // The mail says what it is, so whatever the rules missed is worth a second
  // look — the model still has to answer with a code-shaped string.
  if (looksLikeOtpMail(subject, text)) return true;
  // Without that wording only a short mail holding a five-character-or-longer
  // token qualifies; a newsletter always fails here.
  if (!hasOtpShape(text)) return false;
  if (text.length > 600) return false;
  return /(?<![0-9A-Za-z])(?:\d{5,8}|[A-Z]{5,8})(?![0-9A-Za-z])/.test(text);
}

/**
 * Ask the model for the code when the local rules came up empty and the user
 * has AI turned on. Fire and forget: the caller never waits for it.
 */
export async function enrichOtpWithAi(messageId: number): Promise<boolean> {
  if (aiInFlight >= MAX_AI_IN_FLIGHT) return false;

  const row = getMessageRow(messageId);
  if (!row || row.is_draft) return false;
  if (row.otp_code) return false;
  if (isOtpDismissed(otpFingerprint(row.from_address, row.subject))) return false;

  const body = getMessageBody(messageId);
  const text = [row.subject, body?.text ?? "", body?.html ? htmlToText(body.html) : "", row.snippet]
    .filter((part) => part.trim())
    .join("\n")
    .slice(0, MAX_AI_INPUT_CHARS);
  if (!worthAiLookup(row.subject, text)) return false;

  aiInFlight++;
  try {
    const code = await extractOtpWithAi(row.subject, text);
    if (!code) return false;
    // The rules may have filled this in while the request was in flight.
    const current = getMessageRow(messageId);
    if (!current || current.otp_code) return false;
    setMessageOtp(
      messageId,
      code,
      OTP_MEDIUM,
      otpFingerprint(current.from_address, current.subject),
    );
    return true;
  } finally {
    aiInFlight--;
  }
}

/** "This is not a code": stop offering one for this sender's mail of this shape. */
export function dismissOtpForMessage(messageId: number): void {
  const row = getMessageRow(messageId);
  if (!row) throw new AppError("message.not_found", undefined, 404);
  dismissOtpFingerprint(otpFingerprint(row.from_address, row.subject));
}
