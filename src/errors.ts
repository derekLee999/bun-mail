import type { ErrorParams, Notice } from "../shared/errors.ts";
import { ServerSettingsError } from "../shared/providers.ts";
import { errorMessage } from "./util.ts";

/**
 * A failure the UI knows how to phrase.
 *
 * `code` is the stable key under `errors.<code>` in the dictionaries, `params`
 * are its interpolation values, and `status` is the HTTP status the API answers
 * with. `message` is only for untranslatable detail (an imapflow / SMTP / TLS
 * error) that should reach the user verbatim.
 */
export class AppError extends Error {
  constructor(
    readonly code: string,
    readonly params?: ErrorParams,
    readonly status = 400,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "AppError";
  }
}

/**
 * The notice for anything that was caught. An `AppError` keeps its code and
 * params (and its raw `message`, when it carries one), and so does the shared
 * `ServerSettingsError`, whose code is already a dictionary key; everything
 * else — an imapflow / SMTP / TLS failure, an OS error, a bug — is `internal`
 * with the raw text in `message`, which is the one code the UI shows verbatim.
 */
export function toNotice(error: unknown): Notice {
  if (error instanceof AppError || error instanceof ServerSettingsError) {
    const notice: Notice = { code: error.code };
    if (error.params) notice.params = error.params;
    if (
      error instanceof AppError &&
      error.message &&
      error.message !== error.code
    ) {
      notice.message = error.message;
    }
    return notice;
  }
  return { code: "internal", message: errorMessage(error) };
}
