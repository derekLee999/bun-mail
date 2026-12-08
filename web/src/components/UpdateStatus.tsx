import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { UpdateSnapshot } from "@shared/update";
import { API_BASE } from "../api.ts";
import { i18n } from "../i18n.ts";
import { describeError, noticeText, toApiError } from "../lib/errors.ts";
import { tauriInvoke } from "../lib/native.ts";
import { CloseIcon } from "./Icons.tsx";

/** Poll cadence: fast while a check or download is running, lazy otherwise.
 *  State changes also arrive over the app's SSE stream (see App.tsx), so the
 *  idle poll is only a safety net. */
const BUSY_POLL_MS = 700;
const IDLE_POLL_MS = 10_000;
/** "Already up to date" fades out by itself. */
const AUTO_HIDE_MS = 4500;

function isBusy(snapshot: UpdateSnapshot | null): boolean {
  return (
    snapshot?.phase === "checking" ||
    snapshot?.phase === "downloading" ||
    snapshot?.phase === "installing"
  );
}

/**
 * Update state shown in the window title bar, to the right of the traffic
 * lights. The sidecar owns the state (menu item, 6-hour timer, download and
 * install); this component only mirrors it and forwards user actions.
 */
export default function UpdateStatus() {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<UpdateSnapshot | null>(null);
  const [hidden, setHidden] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const snapshotRef = useRef<UpdateSnapshot | null>(null);

  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  const post = useCallback(async (path: string) => {
    const response = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    if (response.ok) {
      setSnapshot((await response.json()) as UpdateSnapshot);
    }
  }, []);

  const refresh = useCallback(async () => {
    const response = await fetch(`${API_BASE}/api/update`);
    if (!response.ok) return;
    setSnapshot((await response.json()) as UpdateSnapshot);
  }, []);

  // Polling keeps the pill in sync with checks triggered elsewhere (startup,
  // 6-hour timer, menu item) and shows download progress.
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        await refresh();
      } catch {
        // The sidecar can restart; keep polling until it is back.
      }
      if (cancelled) return;
      timer = window.setTimeout(tick, isBusy(snapshotRef.current) ? BUSY_POLL_MS : IDLE_POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [refresh]);

  // State changes are pushed by the sidecar over SSE; no polling latency.
  useEffect(() => {
    const onState = (event: Event) => {
      const detail = (event as CustomEvent<UpdateSnapshot>).detail;
      if (detail) setSnapshot(detail);
    };
    window.addEventListener("bunmail:update-state", onState);
    return () => window.removeEventListener("bunmail:update-state", onState);
  }, []);

  // The native menu item ("Check for Updates…") dispatches this event through the shell.
  useEffect(() => {
    const onCheckFromMenu = () => {
      setLocalError(null);
      void post("/api/update/check").catch(() => {});
    };
    window.addEventListener("bunmail:check-updates", onCheckFromMenu);
    return () => window.removeEventListener("bunmail:check-updates", onCheckFromMenu);
  }, [post]);

  useEffect(() => {
    if (!snapshot) return;
    if (snapshot.phase === "idle") {
      setHidden(true);
      return;
    }
    setHidden(false);
    if (snapshot.phase === "up-to-date") {
      const timer = window.setTimeout(() => setHidden(true), AUTO_HIDE_MS);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [snapshot?.phase, snapshot?.checkedAt, snapshot?.installedVersion, snapshot?.error]);

  const dismiss = useCallback(() => {
    setLocalError(null);
    void post("/api/update/dismiss").catch(() => {});
    setHidden(true);
  }, [post]);

  const startDownload = useCallback(() => {
    setLocalError(null);
    void post("/api/update/download").catch((error: unknown) => {
      setLocalError(describeError(error));
    });
  }, [post]);

  const restart = useCallback(async () => {
    const invoke = tauriInvoke();
    if (!invoke) {
      setLocalError(i18n.t("update.notDesktop"));
      return;
    }
    try {
      await invoke("restart_to_update");
    } catch (error) {
      setLocalError(describeError(toApiError(error)));
    }
  }, []);

  if (!snapshot || hidden) return null;

  const phase = snapshot.phase;
  const error =
    localError ?? (phase === "error" ? (noticeText(snapshot.error) ?? t("update.checkFailed")) : null);
  if (phase === "idle" && !error) return null;

  const percent = snapshot.progress == null ? null : Math.round(snapshot.progress * 100);

  const message = (() => {
    switch (phase) {
      case "checking":
        return t("update.checking");
      case "up-to-date":
        return t("update.upToDate", { version: snapshot.currentVersion });
      case "available":
        return t("update.available", { version: snapshot.latestVersion ?? "" });
      case "downloading":
        return percent == null
          ? t("update.downloading")
          : t("update.downloadingPercent", { percent });
      case "installing":
        return t("update.installing");
      case "installed":
        return t("update.installed", { version: snapshot.installedVersion ?? "" });
      default:
        return "";
    }
  })();

  return (
    <div className={`titlebar-status${error ? " is-error" : ""}`}>
      <div className="update-pill">
        {error ? (
          <>
            <span className="update-message" title={error}>
              {t("update.failedWith", { error })}
            </span>
            <button
              type="button"
              className="update-dismiss"
              title={t("common.close")}
              onClick={dismiss}
            >
              <CloseIcon size={11} />
            </button>
          </>
        ) : (
          <>
            {(phase === "checking" || phase === "installing") && (
              <span className="update-spinner" aria-hidden="true" />
            )}
            <span
              className="update-message"
              title={
                phase === "available"
                  ? (snapshot.notes ??
                    t("update.downloadAndInstall", {
                      version: snapshot.latestVersion ?? t("update.newVersion"),
                    }))
                  : undefined
              }
            >
              {message}
            </span>
            {phase === "downloading" && percent != null && (
              <span className="update-progress" aria-hidden="true">
                <span style={{ width: `${percent}%` }} />
              </span>
            )}
            {phase === "available" && (
              <button type="button" className="update-action" onClick={startDownload}>
                {t("update.update")}
              </button>
            )}
            {phase === "installed" && (
              <button type="button" className="update-action" onClick={() => void restart()}>
                {t("update.restart")}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}