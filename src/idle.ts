/**
 * Idle reclamation policy.
 *
 * A mail window that is not in use (closed, minimized, occluded, or open
 * behind another app) is not reading anything, so the in-memory byte caches
 * (proxied images, sender favicons, hot translations) can be dropped. The
 * IMAP connections are never closed for that reason: they are what delivers
 * the new mail while the window is in the background, and a background
 * window says nothing about the mailbox.
 *
 * The policy is pure so it can be tested without timers or a server: callers
 * own the clock and the caches.
 */
export interface IdleWindow {
  /** When the renderer first reported "not in use", or null while in use. */
  hiddenSince: number | null;
  /** Last API request, used as a request-silence fallback. */
  lastRequestAt: number;
}

/**
 * How long the app has effectively been idle, or null when it is unknown.
 *
 * While the renderer says the window is in use, a request is proof of use: the
 * page polls an endpoint every few seconds, so a long request silence means
 * the renderer is gone or frozen. While it says the window is not in use, that
 * timestamp is authoritative: a reloaded background page may still boot for a
 * moment before it learns it should stay quiet, and that must not postpone
 * the reclamation.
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

/**
 * Whether the gap between two sweeps says the machine was asleep.
 *
 * A sleeping Mac freezes every timer of the process, so the sweep after a
 * long sleep arrives much later than its interval. The sockets of a sleeping
 * machine are usually dead, so the connections are worth rebuilding instead
 * of waiting for a socket timeout to notice. A gap that is only slightly
 * longer than the interval is a busy event loop, not a sleeping machine.
 */
export function looksLikeSleep(gapMs: number, intervalMs: number): boolean {
  return gapMs > Math.max(intervalMs * 3, 120_000);
}
