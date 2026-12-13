import { OTP_MEDIUM, isOtpFresh } from "@shared/otp";
import type { MessageDetail, ThreadSummary } from "@shared/types";

/**
 * The code a list row may offer. A row only carries the code while it can
 * still be typed in: an hour later it is noise in the mailbox.
 */
export function listCode(thread: ThreadSummary): string | null {
  const code = thread.otpCode?.trim();
  if (!code) return null;
  if ((thread.otpConfidence ?? 0) < OTP_MEDIUM) return null;
  // The conversation's own date is not enough: a fresh reply to an old code
  // mail must not make that code look usable.
  return isOtpFresh(thread.otpDate ?? thread.lastDate) ? code : null;
}

/**
 * The code of the message the reader has open. The window does not hide it —
 * the user is already reading this mail — but an expired code is labelled so
 * nobody types it into a form expecting it to work.
 */
export function messageCode(message: MessageDetail): { code: string; fresh: boolean } | null {
  const code = message.otpCode?.trim();
  if (!code) return null;
  if ((message.otpConfidence ?? 0) < OTP_MEDIUM) return null;
  return { code, fresh: isOtpFresh(message.dateReceived) };
}
