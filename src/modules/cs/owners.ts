/**
 * Who each open CS item "sits with", for the morning summary.
 *
 * An item is an order in the CS queue (csFlag). Its owner is decided by the
 * latest person activity on it, across the CS comment thread, replies on its
 * designer tickets, and the "flagged for CS" log:
 *   - a comment that @mentions someone hands the item to those people;
 *   - otherwise it sits with whoever wrote / flagged / replied last;
 *   - no person activity at all (e.g. only a designer ticket) = Unassigned.
 * A comment that flags the order writes its "flagged" log a moment after the
 * comment; that log is part of the same action and never outranks the
 * comment's @. Each item also records who raised it (the last flag), shown
 * next to the order. Pure, so it is unit-tested.
 */

/** A flag log this soon after the same person's comment is the same action. */
export const SAME_ACTION_MS = 2 * 60_000;

export interface OwnerActivity {
  at: Date;
  userId: string | null;
  /** User ids @mentioned (comments only). */
  mentions?: string[];
  kind?: "comment" | "flag" | "reply";
}

export interface OpenCsItem {
  orderId: string;
  orderNumber: string | null;
  activity: OwnerActivity[];
  /** Who put it in the CS queue: a Workbench user, or a name (designer). */
  raisedByUserId?: string | null;
  raisedByName?: string | null;
}

export interface PersonInfo {
  name: string;
  email: string | null;
  /** Workbench username, used for the per-person CS queue link (?owner=). */
  username?: string;
}

export interface OrderRef {
  orderId: string;
  orderNumber: string | null;
  /** Display name of who raised it, when known. */
  raisedBy?: string | null;
}

export interface OwnerGroup extends PersonInfo {
  userId?: string;
  orders: OrderRef[];
}

/** ?owner= value for items nobody has touched. */
export const UNASSIGNED_OWNER = "unassigned";

export function ownersOf(item: OpenCsItem): string[] {
  const comments = item.activity.filter((a) => a.kind === "comment");
  const counted = item.activity.filter(
    (a) =>
      a.kind !== "flag" ||
      !comments.some(
        (c) =>
          c.userId === a.userId &&
          a.at.getTime() >= c.at.getTime() &&
          a.at.getTime() - c.at.getTime() <= SAME_ACTION_MS
      )
  );
  const latest = [...counted].sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  if (!latest) return [];
  const handedTo = (latest.mentions ?? []).filter((id) => id && id !== latest.userId);
  if (handedTo.length > 0) return [...new Set(handedTo)];
  return latest.userId ? [latest.userId] : [];
}

export function groupByOwner(
  items: OpenCsItem[],
  people: Map<string, PersonInfo>
): { groups: OwnerGroup[]; unassigned: OrderRef[] } {
  const byId = new Map<string, OwnerGroup>();
  const unassigned: OrderRef[] = [];
  for (const item of items) {
    const raisedBy =
      (item.raisedByUserId ? people.get(item.raisedByUserId)?.name : null) ?? item.raisedByName ?? null;
    const ref: OrderRef = { orderId: item.orderId, orderNumber: item.orderNumber, raisedBy };
    const owners = ownersOf(item).filter((id) => people.has(id));
    if (owners.length === 0) {
      unassigned.push(ref);
      continue;
    }
    for (const id of owners) {
      const g = byId.get(id) ?? { ...people.get(id)!, userId: id, orders: [] };
      g.orders.push(ref);
      byId.set(id, g);
    }
  }
  const groups = [...byId.values()].sort(
    (a, b) => b.orders.length - a.orders.length || a.name.localeCompare(b.name)
  );
  return { groups, unassigned };
}

/** Order ids for one ?owner= value (a username, or "unassigned"). */
export function orderIdsForOwner(
  owner: string,
  result: { groups: OwnerGroup[]; unassigned: OrderRef[] }
): string[] {
  const key = owner.trim().toLowerCase();
  if (key === UNASSIGNED_OWNER) return result.unassigned.map((o) => o.orderId);
  const g = result.groups.find((x) => x.username?.toLowerCase() === key);
  return g ? g.orders.map((o) => o.orderId) : [];
}
