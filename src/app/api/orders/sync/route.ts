import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { fetchOrders, transformShopifyOrderWithProducts } from "@/lib/shopify/orders";
import {
  syncFulfillmentGroupsFromShopify,
  foIdForLineItems,
} from "@/lib/orders/sync-groups";
import { upsertShipmentFromShopifyFulfillment } from "@/lib/shipments/from-shopify-fulfillment";

/**
 * POST /api/orders/sync
 *
 * Triggers a manual sync of orders from Shopify.
 * Fetches recent orders, transforms them, and upserts into the database.
 * Also syncs fulfillment/tracking data into shipments table.
 */
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const {
      status,
      limit,
      createdAtMin,
      updatedAtMin,
    } = body as {
      status?: string;
      limit?: number;
      createdAtMin?: string;
      updatedAtMin?: string;
    };

    const shopifyOrders = await fetchOrders({
      status,
      limit: limit || 250,
      createdAtMin,
      updatedAtMin,
      fetchAll: true,
    });

    let created = 0;
    let updated = 0;
    const errors: Array<{ shopifyOrderId: string; error: string }> = [];

    for (const shopifyOrder of shopifyOrders) {
      try {
        const { order: orderData, items, fulfillments } =
          await transformShopifyOrderWithProducts(shopifyOrder);

        const existingOrder = await prisma.order.findUnique({
          where: { shopifyOrderId: orderData.shopifyOrderId },
        });

        const isNew = !existingOrder;

        // Denormalize tracking from the latest fulfillment
        const latestFulfillment = fulfillments[0] || null;
        const trackingFields = latestFulfillment
          ? {
              trackingNumber: latestFulfillment.trackingNumber,
              carrier: latestFulfillment.carrier,
            }
          : {};

        // Detect fulfilled-without-tracking (pickup) scenario
        if (
          orderData.shopifyFulfillStatus === "fulfilled" &&
          fulfillments.length === 0 &&
          orderData.internalStatus !== "CANCELLED"
        ) {
          orderData.internalStatus = "PICKED_UP";
        }

        // Auto-flag CS orders based on tags
        const isCsOrder = orderData.tags.some(
          (t) => t.toLowerCase() === "customerservice"
        );
        const csFields = isCsOrder
          ? { csFlag: true, internalStatus: "REVIEW" as const }
          : {};

        // Auto-detect print files to set printStatus
        const hasDesignFiles = items.some(
          (item) => item.designFileUrl && item.itemType !== "printed_apparel"
        );
        const printFields = isNew && hasDesignFiles
          ? { printStatus: "READY" as const }
          : {};

        // Don't overwrite an operator's manual delivery-method change
        const shippingMethodField = existingOrder?.shippingMethodManual
          ? {}
          : { shippingMethod: orderData.shippingMethod };

        const upsertedOrder = await prisma.order.upsert({
          where: { shopifyOrderId: orderData.shopifyOrderId },
          create: {
            ...orderData,
            ...trackingFields,
            ...csFields,
            ...printFields,
          },
          update: {
            shopifyStatus: orderData.shopifyStatus,
            shopifyFulfillStatus: orderData.shopifyFulfillStatus,
            shopifyUpdatedAt: orderData.shopifyUpdatedAt,
            shopifyRawJson: orderData.shopifyRawJson,
            customerName: orderData.customerName,
            customerEmail: orderData.customerEmail,
            customerPhone: orderData.customerPhone,
            shippingAddress: orderData.shippingAddress,
            totalPrice: orderData.totalPrice,
            currency: orderData.currency,
            ...shippingMethodField,
            isPickup: orderData.isPickup,
            tags: orderData.tags,
            notes: orderData.notes,
            ...trackingFields,
            ...csFields,
          },
        });

        // A line whose file was replaced here (by hand, or by a push from the
        // gangsheet app) keeps it: Shopify still lists the customer's file,
        // and writing that back would silently undo the replacement. Same
        // rule as refreshPrintFileUrls.
        const replacedLines = new Set(
          (
            await prisma.orderItem.findMany({
              where: {
                orderId: upsertedOrder.id,
                originalDesignFileUrl: { not: null },
              },
              select: { shopifyLineItemId: true },
            })
          ).map((line) => line.shopifyLineItemId)
        );

        // Upsert line items
        for (const item of items) {
          await prisma.orderItem.upsert({
            where: { shopifyLineItemId: item.shopifyLineItemId },
            create: {
              ...item,
              orderId: upsertedOrder.id,
            },
            update: {
              title: item.title,
              variantTitle: item.variantTitle,
              sku: item.sku,
              vendor: item.vendor,
              quantity: item.quantity,
              price: item.price,
              ...(replacedLines.has(item.shopifyLineItemId)
                ? {}
                : {
                    designFileUrl: item.designFileUrl,
                    designFileUrls: item.designFileUrls,
                  }),
              mockupUrl: item.mockupUrl ?? undefined,
              itemType: item.itemType,
              soldPerSheet: item.soldPerSheet,
            },
          });
        }

        // Natively split order: persist per-group fulfillment order ids and
        // delivery methods (Standard/Express per group)
        await syncFulfillmentGroupsFromShopify(upsertedOrder.id, shopifyOrder);

        // Upsert shipments from fulfillments (tracking data). Attach each to
        // its split group (null = whole order) so per-group tracking shows
        // fulfillments created in Shopify admin.
        for (const f of fulfillments) {
          const foId = await foIdForLineItems(upsertedOrder.id, f.lineItemIds);
          await upsertShipmentFromShopifyFulfillment({
            orderId: upsertedOrder.id,
            shopifyFulfillmentId: f.shopifyFulfillmentId,
            trackingNumber: f.trackingNumber,
            trackingUrl: f.trackingUrl,
            carrier: f.carrier,
            status: f.shipmentStatus || f.status,
            shippedAt: f.shippedAt,
            shopifyFulfillmentOrderId: foId,
          });
        }

        // Auto-link reship orders to original
        if (
          orderData.tags.includes("reship") &&
          orderData.tags.includes("customerservice") &&
          !upsertedOrder.reshipForOrderId
        ) {
          const noteMatch = (shopifyOrder.note || "").match(/Reship for original order [#]?(\S+)/);
          if (noteMatch) {
            const originalOrderNum = noteMatch[1].startsWith("#") ? noteMatch[1] : `#${noteMatch[1]}`;
            const originalOrder = await prisma.order.findFirst({
              where: { shopifyOrderNumber: originalOrderNum },
              select: { id: true },
            });
            if (originalOrder) {
              await prisma.order.update({
                where: { id: upsertedOrder.id },
                data: { reshipForOrderId: originalOrder.id },
              });
            }
          }
        }

        await prisma.orderLog.create({
          data: {
            orderId: upsertedOrder.id,
            userId: session.user?.id,
            action: "synced",
            toValue: isNew ? "created" : "updated",
            message: isNew
              ? `Order ${orderData.shopifyOrderNumber} synced from Shopify (new)${latestFulfillment ? ` [tracking: ${latestFulfillment.trackingNumber}]` : ""}`
              : `Order ${orderData.shopifyOrderNumber} synced from Shopify (updated)`,
            metadata: {
              shopifyOrderId: orderData.shopifyOrderId,
              shopifyStatus: orderData.shopifyStatus,
              shopifyFulfillStatus: orderData.shopifyFulfillStatus,
            },
          },
        });

        if (isNew) {
          created++;
        } else {
          updated++;
        }
      } catch (err) {
        const errorMessage =
          err instanceof Error ? err.message : "Unknown error";
        errors.push({
          shopifyOrderId: String(shopifyOrder.id),
          error: errorMessage,
        });
      }
    }

    return NextResponse.json({
      success: true,
      summary: {
        fetched: shopifyOrders.length,
        created,
        updated,
        errors: errors.length,
      },
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (err) {
    const errorMessage =
      err instanceof Error ? err.message : "Unknown error";
    console.error("Shopify sync failed:", errorMessage);
    return NextResponse.json(
      { error: "Sync failed", details: errorMessage },
      { status: 500 }
    );
  }
}
