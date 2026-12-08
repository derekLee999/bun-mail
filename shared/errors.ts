// Error and notice contract shared by the Bun sidecar, the Rust shell and the
// React UI.
//
// The API no longer returns user-facing text. It returns a stable `code` and
// optional `params`; the UI renders them through `errors.<code>` in the active
// language. `message` is reserved for text that is not ours to translate: an
// imapflow / SMTP / TLS error, an OS error, an HTTP status line.

/** Interpolation values for `errors.<code>`. Lists are joined by the sender. */
export type ErrorParams = Record<string, string | number>;

/**
 * One machine-readable outcome the UI has to phrase.
 *
 * A param value that starts with `@` is an i18n key rather than literal text:
 * the UI translates it before interpolating (`@mailbox.role.archive`), so a
 * server-side enum such as a folder role never leaks English into the message.
 */
export interface Notice {
  code: string;
  params?: ErrorParams;
  /** Untranslatable detail shown as-is when the code has no translation. */
  message?: string;
}

/** Body of a failed API response. */
export interface ApiErrorBody {
  error: Notice;
}

/** True for a value that already follows the `Notice` shape. */
export function isNotice(value: unknown): value is Notice {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { code?: unknown }).code === "string"
  );
}
