import { prisma } from "@/lib/prisma";
import { splitFulfillmentOrders, type SplitGroup } from "@/lib/shopify/split";
import { syncGroupMethodsFromShopify } from "@/lib/orders/sync-groups";

/**
 * Ensure the order's fulfillment groups mirror how the blanks actually ship:
 * one group per supplier (an order can push to several factories, each with
 * its own tracking), one group for not-yet-pushed blanks, one for everything
 * else (transfer etc). Idempotent — no Shopify calls when the current groups
 * already match. Shared by the split-blanks route, the OMS label flow, and
 * the tracking→Shopify sync.
 */
export async function ensureBlanksSplit(
  orderId: string,
  userId?: string
): Promise<{
  split: boolean;
  error?: string;
  /** itemId → fulfillment order id after the operation (null when unknown). */
  foIdByItemId: Record<string, string> | null;
}> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      orderItems: {
        select: {
          id: true,
          itemType: true,
          supplierId: true,
          shopifyLineItemId: true,
          shopifyFulfillmentOrderId: true,
        },
      },
    },
  });
  if (!order) return { split: false, error: "Order not found", foIdByItemId: null };

  // Supplier-pushable categories: blanks ("other") and printed apparel both
  // ship from a factory and split the same way.
  const PUSHABLE_TYPES = ["other", "printed_apparel"];
  const blanks = order.orderItems.filter((i) => PUSHABLE_TYPES.includes(i.itemType));
  if (blanks.length === 0) {
    return { split: false, error: "Order has no blank items", foIdByItemId: null };
  }
  const others = order.orderItems.filter((i) => !PUSHABLE_TYPES.includes(i.itemType));

  // Desired partition: pushable items per supplier (unpushed ones grouped
  // per category so blanks and printed apparel don't share a group) + the rest
  const bySupplier = new Map<string, typeof blanks>();
  for (const item of blanks) {
    const key = item.supplierId ?? `__unassigned_${item.itemType}__`;
    bySupplier.set(key, [...(bySupplier.get(key) ?? []), item]);
  }
  const desired = [...bySupplier.values()];
  if (others.length > 0) desired.push(others);

  const currentFoOf = (itemId: string) =>
    order.orderItems.find((i) => i.id === itemId)?.shopifyFulfillmentOrderId ?? null;

  if (desired.length <= 1) {
    return { split: false, foIdByItemId: null };
  }

  // Already separated? Every desired group shares one non-null foId that no
  // other group uses.
  const groupFoSets = desired.map((g) => new Set(g.map((i) => currentFoOf(i.id))));
  const separated = groupFoSets.every((set, idx) => {
    if (set.size !== 1 || set.has(null)) return false;
    const fo = [...set][0];
    return groupFoSets.every((other, j) => j === idx || !other.has(fo));
  });
  if (separated) {
    const foIdByItemId: Record<string, string> = {};
    for (const i of order.orderItems) {
      if (i.shopifyFulfillmentOrderId) foIdByItemId[i.id] = i.shopifyFulfillmentOrderId;
    }
    return { split: false, foIdByItemId };
  }

  if (!order.shopifyOrderId) {
    return { split: false, error: "Order is not linked to Shopify — cannot split", foIdByItemId: null };
  }
  if (order.orderItems.some((i) => !i.shopifyLineItemId)) {
    return {
      split: false,
      error: "Order has items without Shopify line item ids — cannot split",
      foIdByItemId: null,
    };
  }

  const shopifyGroups: SplitGroup[] = desired.map((g) => ({
    shopifyLineItemIds: g.map((i) => i.shopifyLineItemId!),
  }));

  let mapping: Record<string, string>;
  try {
    mapping = await splitFulfillmentOrders(order.shopifyOrderId, shopifyGroups);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Split failed";
    await prisma.orderLog.create({
      data: {
        orderId,
        userId,
        action: "fulfillment_split_failed",
        message: msg.substring(0, 500),
      },
    });
    return { split: false, error: msg, foIdByItemId: null };
  }

  const foIdByItemId: Record<string, string> = {};
  await prisma.$transaction(async (tx) => {
    for (const item of order.orderItems) {
      const foId = item.shopifyLineItemId ? mapping[item.shopifyLineItemId] : undefined;
      if (!foId) continue;
      foIdByItemId[item.id] = foId;
      await tx.orderItem.update({
        where: { id: item.id },
        data: { shopifyFulfillmentOrderId: foId },
      });
    }
    await tx.orderLog.create({
      data: {
        orderId,
        userId,
        action: "fulfillment_split",
        message: `Auto-split into ${desired.length} fulfillment group(s) (blanks per supplier)`,
        metadata: { groups: desired.map((g) => g.map((i) => i.id)) },
      },
    });
  });

  await syncGroupMethodsFromShopify(orderId, order.shopifyOrderId);
  return { split: true, foIdByItemId };
}

/**
 * Auto-split a newly arrived order whose items ship from different places,
 * so nobody has to open the Split Fulfillment dialog for the ordinary case:
 * factory categories (blanks, printed apparel) each in their own group,
 * in-house items (transfers, free samples) together in theirs — the same
 * partition `ensureBlanksSplit` keeps at push time.
 *
 * Runs once, on orders/create. Anything in doubt is left exactly as it is
 * for a person and the dialog: pickup orders, orders already fulfilled or
 * cancelled, items without Shopify line item ids, and whatever Shopify
 * refuses to split (that refusal is on the order's log). Never throws —
 * a failed split must not fail the webhook that delivers the order.
 */
export async function autoSplitOnArrival(orderId: string): Promise<void> {
  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { isPickup: true, internalStatus: true, shopifyFulfillStatus: true },
    });
    if (
      !order ||
      order.isPickup ||
      order.shopifyFulfillStatus === "fulfilled" ||
      order.internalStatus === "CANCELLED"
    ) {
      return;
    }
    const result = await ensureBlanksSplit(orderId);
    if (result.split) {
      console.log(`[AutoSplit] order ${orderId}: split on arrival`);
    } else if (result.error && result.error !== "Order has no blank items") {
      // Left for the Split Fulfillment dialog; Shopify refusals are already
      // on the order's log (fulfillment_split_failed).
      console.warn(`[AutoSplit] order ${orderId}: left for manual split — ${result.error}`);
    }
  } catch (e) {
    console.error(
      `[AutoSplit] order ${orderId}:`,
      e instanceof Error ? e.message : e
    );
  }
}
