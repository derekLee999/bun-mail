import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { copyText } from "../lib/clipboard.ts";

/**
 * Copy a code and show that it worked. Kept as a hook so the compact chip and
 * the reader's bar behave the same way.
 */
function useCopyCode(code: string): { copied: boolean; copy: () => void } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const copy = useCallback(() => {
    void copyText(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1600);
    });
  }, [code]);

  return { copied, copy };
}

interface OtpChipProps {
  code: string;
}

/**
 * The code inside a list row. The row itself is a button, so this is a plain
 * element that stops the click before it selects the conversation.
 */
export function OtpChip({ code }: OtpChipProps) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyCode(code);
  return (
    <span
      className={`otp-chip ${copied ? "copied" : ""}`}
      role="button"
      tabIndex={-1}
      title={t("list.row.otpCopy", { code })}
      onClick={(event) => {
        event.stopPropagation();
        event.preventDefault();
        copy();
      }}
    >
      {copied ? t("list.row.otpCopied") : code}
    </span>
  );
}

interface OtpBarProps {
  code: string;
  /** False once the code is older than an hour: it may already be dead. */
  fresh: boolean;
  onDismiss: () => void;
}

/** The reader's bar: the code, one click to copy it, and a way to say "wrong". */
export function OtpBar({ code, fresh, onDismiss }: OtpBarProps) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyCode(code);
  return (
    <div className={`otp-bar ${fresh ? "" : "stale"}`}>
      <span className="otp-bar-label">{t("reader.otp.label")}</span>
      <button className="otp-bar-code" onClick={copy} title={t("reader.otp.copy")}>
        {code}
      </button>
      <button className="otp-bar-copy" onClick={copy}>
        {copied ? t("reader.otp.copied") : t("reader.otp.copy")}
      </button>
      <span className="otp-bar-note">{fresh ? "" : t("reader.otp.stale")}</span>
      <button className="otp-bar-dismiss" onClick={onDismiss}>
        {t("reader.otp.dismiss")}
      </button>
    </div>
  );
}
