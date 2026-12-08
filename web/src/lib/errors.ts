import i18next from "i18next";
import { isNotice, type ErrorParams, type Notice } from "@shared/errors.ts";

/** A failed API call or shell command, as a code the UI can phrase. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly params?: ErrorParams,
    message?: string,
    readonly status?: number,
  ) {
    super(message ?? code);
    this.name = "ApiError";
  }
}

/** Normalizes what `invoke()` rejects with: a `{ code, params }` object or text. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (isNotice(error)) return new ApiError(error.code, error.params, error.message);
  return new ApiError("internal", undefined, error instanceof Error ? error.message : String(error));
}

/** `@key` params are i18n keys; the UI translates them before interpolating. */
function translateParams(params: ErrorParams | undefined): ErrorParams | undefined {
  if (!params) return undefined;
  const translated: ErrorParams = {};
  for (const [key, value] of Object.entries(params)) {
    translated[key] =
      typeof value === "string" && value.startsWith("@")
        ? (i18next.t(value.slice(1)) as string)
        : value;
  }
  return translated;
}

/**
 * The text of a notice in the active language, or null when there is none.
 * `internal` keeps its raw message: it is the only code that has no wording of
 * its own, and the detail (an IMAP or TLS error) is what the user needs.
 */
export function noticeText(notice: Notice | null | undefined): string | null {
  if (!notice) return null;
  const key = `errors.${notice.code}`;
  if (notice.code !== "internal" && i18next.exists(key)) {
    const params = translateParams(notice.params);
    return (params ? i18next.t(key, params) : i18next.t(key)) as string;
  }
  return notice.message ?? (i18next.t("errors.internal") as string);
}

/** What to show for anything that was thrown. */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) return noticeText(error) ?? error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
