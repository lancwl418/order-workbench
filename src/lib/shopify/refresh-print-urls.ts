import { prisma } from "@/lib/prisma";
import { fetchOrderById, transformShopifyOrderWithProducts } from "./orders";

/**
 * Refresh designFileUrl(s) for all order items by re-fetching from Shopify.
 *
 * Only updates items whose URL has NOT been manually replaced
 * (i.e. originalDesignFileUrl is null). If the user replaced a file,
 * we respect their replacement and skip that item.
 *
 * Also promotes an item when the fresh classification says so: to ready_print
 * (e.g. the product was tagged `readyprint` after the order synced) or from
 * "other" to printed_apparel (the product type was set after the sync), and
 * refreshes the printed-apparel mockup image.
 *
 * Returns the number of items updated.
 */
export async function refreshPrintFileUrls(orderId: string): Promise<number> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      shopifyOrderId: true,
      orderItems: {
        select: {
          id: true,
          shopifyLineItemId: true,
          itemType: true,
          soldPerSheet: true,
          designFileUrl: true,
          designFileUrls: true,
          mockupUrl: true,
          originalDesignFileUrl: true,
        },
      },
    },
  });

  if (!order?.shopifyOrderId) return 0;

  let shopifyOrder;
  try {
    shopifyOrder = await fetchOrderById(order.shopifyOrderId);
  } catch (e) {
    console.error("Failed to fetch order from Shopify for URL refresh:", e);
    return 0;
  }

  const { items: freshItems } = await transformShopifyOrderWithProducts(shopifyOrder);

  // Build lookup: shopifyLineItemId → fresh item data
  const freshMap = new Map<
    string,
    {
      designFileUrl: string | null;
      designFileUrls: string[];
      mockupUrl: string | null;
      itemType: string;
      soldPerSheet: boolean;
    }
  >();
  for (const item of freshItems) {
    freshMap.set(item.shopifyLineItemId, {
      designFileUrl: item.designFileUrl,
      designFileUrls: item.designFileUrls,
      mockupUrl: item.mockupUrl ?? null,
      itemType: item.itemType,
      soldPerSheet: item.soldPerSheet,
    });
  }

  let updated = 0;

  for (const dbItem of order.orderItems) {
    if (!dbItem.shopifyLineItemId) continue;

    // Skip manually replaced files
    if (dbItem.originalDesignFileUrl) continue;

    const fresh = freshMap.get(dbItem.shopifyLineItemId);
    if (!fresh) continue;

    // A null fresh URL means Shopify has no file (metafield/property removed
    // or never set) — keep whatever we have rather than clearing it.
    const hasFreshFile = !!fresh.designFileUrl;
    const freshUrls = fresh.designFileUrls ?? [];
    const urlChanged = hasFreshFile && fresh.designFileUrl !== dbItem.designFileUrl;
    const urlsChanged =
      hasFreshFile && freshUrls.join("\n") !== (dbItem.designFileUrls ?? []).join("\n");
    const typeChanged =
      (fresh.itemType === "ready_print" && dbItem.itemType !== "ready_print") ||
      (fresh.itemType === "printed_apparel" && dbItem.itemType === "other");
    const mockupChanged = !!fresh.mockupUrl && fresh.mockupUrl !== dbItem.mockupUrl;
    // Backfill: orders ingested before the flag existed pick it up here
    const soldPerSheetChanged = fresh.soldPerSheet !== dbItem.soldPerSheet;

    if (urlChanged || urlsChanged || typeChanged || mockupChanged || soldPerSheetChanged) {
      await prisma.orderItem.update({
        where: { id: dbItem.id },
        data: {
          ...(hasFreshFile
            ? { designFileUrl: fresh.designFileUrl, designFileUrls: freshUrls }
            : {}),
          ...(typeChanged ? { itemType: fresh.itemType } : {}),
          ...(mockupChanged ? { mockupUrl: fresh.mockupUrl } : {}),
          ...(soldPerSheetChanged ? { soldPerSheet: fresh.soldPerSheet } : {}),
        },
      });
      updated++;
    }
  }

  return updated;
}
