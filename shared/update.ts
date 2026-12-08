/** Shared contract between the Bun sidecar (`/api/update`) and the web UI. */

import type { Notice } from "./errors.ts";

export type UpdatePhase =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "installing"
  | "installed"
  | "error";

export interface UpdateSnapshot {
  phase: UpdatePhase;
  /** Version of the running app bundle. */
  currentVersion: string;
  /** Version advertised by the newest published release, once known. */
  latestVersion: string | null;
  notes: string | null;
  releaseUrl: string | null;
  /** ISO timestamp of the last completed check. */
  checkedAt: string | null;
  /** 0..1 while downloading. */
  progress: number | null;
  receivedBytes: number | null;
  totalBytes: number | null;
  /** Version that has been installed and is waiting for a relaunch. */
  installedVersion: string | null;
  /** False in `tauri dev`, where the app has no bundle to replace. */
  canInstall: boolean;
  error: Notice | null;
}