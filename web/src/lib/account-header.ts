// Click handling for an account header in the sidebar.
//
// A single click selects the account and expands its folder list, while a
// double-click on an account that was already expanded collapses it. Browsers
// report how many clicks are in the current gesture via MouseEvent.detail, so
// the first click records whether the account was expanded; the second click
// can then collapse exactly the accounts the gesture started out expanded.

export interface AccountClickGesture {
  accountId: string;
  /** Whether the account was expanded before the gesture's first click. */
  wasExpanded: boolean;
}

export interface AccountHeaderClickResult {
  /** True when this click should collapse the account instead of expanding. */
  collapse: boolean;
  /** State the next click in the sequence should compare against. */
  gesture: AccountClickGesture | null;
}

export function resolveAccountHeaderClick(
  previousGesture: AccountClickGesture | null,
  clickCount: number,
  accountId: string,
  isExpanded: boolean,
): AccountHeaderClickResult {
  const isSecondClick = clickCount >= 2;
  const previous = previousGesture;
  if (
    isSecondClick &&
    previous &&
    previous.accountId === accountId &&
    previous.wasExpanded
  ) {
    // Collapse only accounts that were expanded when the gesture began. A
    // double-click on a collapsed account leaves it expanded: the first click
    // of that gesture already selected and expanded it.
    return { collapse: true, gesture: null };
  }

  return {
    collapse: false,
    gesture: { accountId, wasExpanded: isExpanded },
  };
}