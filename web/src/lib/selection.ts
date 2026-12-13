// Multi-select arithmetic for the thread list. The list keeps the visible row
// order; these helpers turn a gesture into the set of selected ids.

/** Add the id when it is missing, remove it when it is there. */
export function toggleSelection(current: ReadonlySet<number>, id: number): Set<number> {
  const next = new Set(current);
  if (!next.delete(id)) next.add(id);
  return next;
}

/**
 * Ids from the anchor row to the target row, in list order, both included.
 * An anchor that is gone (or was never set) leaves just the target.
 */
export function rangeIds(
  order: readonly number[],
  anchorId: number | null,
  targetId: number,
): number[] {
  const target = order.indexOf(targetId);
  if (target < 0) return [];
  const anchor = anchorId == null ? -1 : order.indexOf(anchorId);
  if (anchor < 0) return [targetId];
  const [from, to] = anchor <= target ? [anchor, target] : [target, anchor];
  return order.slice(from, to + 1);
}

/**
 * Drop ids that are no longer in the list. The same set is returned when
 * nothing changed, so a refresh does not re-render the list.
 */
export function pruneSelection(
  current: ReadonlySet<number>,
  visibleIds: readonly number[],
): Set<number> {
  if (!current.size) return current as Set<number>;
  const visible = new Set(visibleIds);
  let changed = false;
  const next = new Set<number>();
  for (const id of current) {
    if (visible.has(id)) next.add(id);
    else changed = true;
  }
  return changed ? next : (current as Set<number>);
}

/**
 * The first `limit` ids, so a Shift range or "select all" stops at the batch
 * ceiling instead of growing without bound.
 */
export function capSelection(ids: readonly number[], limit: number): {
  ids: number[];
  dropped: number;
} {
  if (ids.length <= limit) return { ids: [...ids], dropped: 0 };
  return { ids: ids.slice(0, limit), dropped: ids.length - limit };
}
