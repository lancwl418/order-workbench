/** The fields of an order item that a revert reads. */
export interface RevertableItem {
  id: string;
  designFileUrl: string | null;
  designFileUrls: string[];
  originalDesignFileUrl: string | null;
}

/** One line going back to its own file. */
export interface RevertStep {
  id: string;
  designFileUrl: string;
  designFileUrls: string[];
}

/**
 * Which lines go back to which file when the replaced file `sourceUrl` is
 * reverted: every line pointing at it returns to ITS OWN original.
 *
 * One replaced file can stand in for several lines' files — a gangsheet-app
 * push repoints all of an order's gangsheet lines at one sheet. Reverting
 * through replace-file (one URL for every line) would put them all on the
 * first line's file, and the other lines' designs would not be printed.
 *
 * Lines without a recorded original, already on it, or on a multi-sheet set
 * (which has no single file to go back from) are left alone.
 */
export function revertPlan(items: RevertableItem[], sourceUrl: string): RevertStep[] {
  const steps: RevertStep[] = [];
  for (const item of items) {
    const original = item.originalDesignFileUrl;
    if (!original || original === sourceUrl) continue;
    if (item.designFileUrls.length > 1) continue;
    const pointsAtSource =
      item.designFileUrl === sourceUrl || item.designFileUrls[0] === sourceUrl;
    if (!pointsAtSource) continue;
    steps.push({
      id: item.id,
      designFileUrl: original,
      designFileUrls: item.designFileUrls.length === 1 ? [original] : [],
    });
  }
  return steps;
}
