/**
 * Idle reclamation policy.
 *
 * A mail window that has been closed (hidden) is not reading anything, so the
 * in-memory byte caches (proxied images, sender favicons, hot translations)
 * can be dropped, and after a longer absence the IMAP connections can be
 * closed until the window is shown again.
 *
 * The policy is pure so it can be tested without timers or a server: callers
 * own the clock and the caches.
 */
export interface IdleWindow {
  /** When the renderer first reported itself hidden, or null while visible. */
  hiddenSince: number | null;
  /** Last API request, used as a request-silence fallback. */
  lastRequestAt: number;
}

/**
 * How long the app has effectively been idle, or null when it is unknown.
 *
 * While the renderer says it is visible, a request is proof of use: the page
 * polls an endpoint every few seconds, so a long request silence means the
 * renderer is gone or frozen. While it says it is hidden the hide timestamp is
 * authoritative: a stale hidden page may still poll for a while before WebKit
 * suspends it, and that must not postpone the reclamation.
 */
export function idleForMs(state: IdleWindow, now: number): number | null {
  const since = state.hiddenSince ?? state.lastRequestAt;
  return Math.max(0, now - since);
}

/** Whether the idle cache tier has been reached (0 disables the tier). */
export function shouldTrimCaches(
  state: IdleWindow,
  now: number,
  thresholdMs: number,
): boolean {
  if (thresholdMs <= 0) return false;
  const idle = idleForMs(state, now);
  return idle !== null && idle >= thresholdMs;
}

/** Whether the sync-suspension tier has been reached (0 disables the tier). */
export function shouldSuspendSync(
  state: IdleWindow,
  now: number,
  thresholdMs: number,
): boolean {
  if (thresholdMs <= 0) return false;
  const idle = idleForMs(state, now);
  return idle !== null && idle >= thresholdMs;
}