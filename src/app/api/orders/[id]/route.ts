import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { orderUpdateSchema } from "@/lib/validators";
import { onOrderStatusChanged } from "@/lib/exceptions/realtime";
import { INTERNAL_STATUSES, shouldAutoClearCsFlag } from "@/lib/constants";
import {
  markOrderFulfilledInShopify,
  markOrderReadyForPickupInShopify,
} from "@/lib/shopify/fulfillments";
import { notifyAngelCsFlagged } from "@/lib/notifications";
import { recordCsEvent } from "@/modules/cs";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;

  const order = await prisma.order.findUnique({
    where: { id },
    include: {
      orderItems: true,
      shipments: { orderBy: { createdAt: "desc" } },
      orderLogs: {
        orderBy: { createdAt: "desc" },
        take: 50,
        include: { user: { select: { displayName: true, username: true } } },
      },
      printLogs: {
        orderBy: { startedAt: "desc" },
        take: 20,
        include: { user: { select: { displayName: true, username: true } } },
      },
      exceptions: {
        where: { status: { in: ["OPEN", "INVESTIGATING"] } },
        orderBy: { detectedAt: "desc" },
        include: {
          shipment: {
            select: { trackingNumber: true, carrier: true, status: true },
          },
        },
      },
    },
  });

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  return NextResponse.json(order);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const body = await req.json();
  const parsed = orderUpdateSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid data", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const existing = await prisma.order.findUnique({ where: { id } });
  if (!existing) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  const { flagComment, ...updateData } = parsed.data;

  // Manual delivery-method change: flag it so Shopify sync stops overwriting
  if (
    updateData.shippingMethod !== undefined &&
    updateData.shippingMethod !== existing.shippingMethod
  ) {
    (updateData as Record<string, unknown>).shippingMethodManual = true;
  }

  // Auto-set REVIEW when CS-flagged, revert to previous status when unflagged
  if (updateData.csFlag !== undefined && updateData.csFlag !== existing.csFlag && !updateData.internalStatus) {
    if (updateData.csFlag) {
      updateData.internalStatus = "REVIEW";
    } else {
      // Look up the status before CS was flagged
      const flagLog = await prisma.orderLog.findFirst({
        where: { orderId: id, action: "cs_flagged" },
        orderBy: { createdAt: "desc" },
      });
      const previousStatus = flagLog?.fromValue;
      const validStatuses: readonly string[] = INTERNAL_STATUSES;
      if (previousStatus && validStatuses.includes(previousStatus) && previousStatus !== existing.internalStatus) {
        (updateData as Record<string, unknown>).internalStatus = previousStatus;
      } else if (existing.internalStatus === "REVIEW") {
        updateData.internalStatus = "OPEN";
      }
    }
  }

  // Auto-clear csFlag when status moves beyond OPEN/REVIEW (entering production)
  if (
    updateData.internalStatus &&
    updateData.csFlag === undefined &&
    shouldAutoClearCsFlag(updateData.internalStatus, existing.csFlag)
  ) {
    (updateData as Record<string, unknown>).csFlag = false;
  }

  // Auto-sync printStatus based on order status changes
  if (updateData.internalStatus && !updateData.printStatus) {
    const DONE_TRIGGER = ["SHIPPED", "DELAYED", "DISMISSED", "CANCELLED", "PICKED_UP", "READY_FOR_PICKUP"];
    const READY_TRIGGER = ["OPEN", "REVIEW", "LABEL_CREATED"];
    if (DONE_TRIGGER.includes(updateData.internalStatus) && existing.printStatus !== "DONE") {
      (updateData as Record<string, unknown>).printStatus = "DONE";
    } else if (READY_TRIGGER.includes(updateData.internalStatus) && existing.printStatus === "DONE") {
      (updateData as Record<string, unknown>).printStatus = "READY";
    }
  }

  const order = await prisma.order.update({
    where: { id },
    data: updateData,
    include: {
      orderItems: true,
      _count: { select: { shipments: true } },
    },
  });

  // Log changes
  const logEntries = [];
  if (
    updateData.internalStatus &&
    updateData.internalStatus !== existing.internalStatus
  ) {
    logEntries.push({
      orderId: id,
      userId: session.user?.id,
      action: "status_change",
      fromValue: existing.internalStatus,
      toValue: updateData.internalStatus,
      message: `Status changed from ${existing.internalStatus} to ${updateData.internalStatus}`,
    });
  }
  if (
    updateData.printStatus &&
    updateData.printStatus !== existing.printStatus
  ) {
    logEntries.push({
      orderId: id,
      userId: session.user?.id,
      action: "print_status_change",
      fromValue: existing.printStatus,
      toValue: updateData.printStatus,
      message: `Print status changed from ${existing.printStatus} to ${updateData.printStatus}`,
    });
  }
  if (
    updateData.shippingRoute &&
    updateData.shippingRoute !== existing.shippingRoute
  ) {
    logEntries.push({
      orderId: id,
      userId: session.user?.id,
      action: "route_change",
      fromValue: existing.shippingRoute,
      toValue: updateData.shippingRoute,
      message: `Shipping route changed to ${updateData.shippingRoute}`,
    });
  }
  if (updateData.csFlag !== undefined && updateData.csFlag !== existing.csFlag) {
    logEntries.push({
      orderId: id,
      userId: session.user?.id,
      action: updateData.csFlag ? "cs_flagged" : "cs_unflagged",
      fromValue: existing.internalStatus,
      toValue: updateData.csFlag ? "REVIEW" : (updateData.internalStatus || existing.internalStatus),
    });
  }
  if (updateData.notes !== undefined && updateData.notes !== existing.notes) {
    logEntries.push({
      orderId: id,
      userId: session.user?.id,
      action: "note_added",
      toValue: updateData.notes || "",
    });
  }
  if (
    updateData.shippingMethod !== undefined &&
    updateData.shippingMethod !== existing.shippingMethod
  ) {
    logEntries.push({
      orderId: id,
      userId: session.user?.id,
      action: "delivery_method_change",
      fromValue: existing.shippingMethod || "",
      toValue: updateData.shippingMethod || "",
      message: `Delivery method changed from "${existing.shippingMethod || "-"}" to "${updateData.shippingMethod || "-"}"`,
    });
  }

  if (logEntries.length > 0) {
    await prisma.orderLog.createMany({ data: logEntries });
  }

  // Notify Angel when CS-flagged
  if (updateData.csFlag && updateData.csFlag !== existing.csFlag) {
    const fromName = session.user?.name || session.user?.email || "Someone";
    const orderNumber = existing.shopifyOrderNumber || id.slice(0, 8);
    notifyAngelCsFlagged(id, orderNumber, session.user?.id, fromName).catch(() => {});
    // A comment written in the same flag action goes on this one card (with
    // its @s); the cs-comments route then skips its separate @ card.
    let mentioned: { name: string; email: string | null }[] | undefined;
    if (flagComment && flagComment.mentions.length > 0) {
      try {
        const users = await prisma.user.findMany({
          where: { id: { in: flagComment.mentions.filter((uid) => uid !== session.user?.id) } },
          select: { username: true, displayName: true, email: true },
        });
        mentioned = users.map((u) => ({ name: u.displayName || u.username, email: u.email }));
      } catch (e) {
        console.error("[cs-events] flag mention lookup failed:", e);
      }
    }
    void recordCsEvent("cs.order_flagged", id, {
      by: fromName,
      source: "manual",
      issueType: updateData.csIssueType ?? existing.csIssueType,
      priority: updateData.csPriority ?? existing.csPriority,
      note: flagComment ? flagComment.content : (updateData.csNote ?? existing.csNote),
      ...(mentioned?.length ? { mentioned } : {}),
    });
  }

  // Auto-create exception when CS flags shipping_issue
  if (
    updateData.csFlag &&
    updateData.csFlag !== existing.csFlag &&
    (updateData.csIssueType === "shipping_issue" || existing.csIssueType === "shipping_issue")
  ) {
    const hasActiveException = await prisma.orderException.findFirst({
      where: { orderId: id, status: { in: ["OPEN", "INVESTIGATING"] } },
    });
    if (!hasActiveException) {
      await prisma.orderException.create({
        data: {
          orderId: id,
          type: "DELIVERY_FAILURE",
          severity: "MEDIUM",
          note: "Created from CS shipping issue flag",
        },
      });
    }
  }
  // Also create exception when issue type changed to shipping_issue on already-flagged order
  if (
    updateData.csIssueType === "shipping_issue" &&
    existing.csIssueType !== "shipping_issue" &&
    existing.csFlag
  ) {
    const hasActiveException = await prisma.orderException.findFirst({
      where: { orderId: id, status: { in: ["OPEN", "INVESTIGATING"] } },
    });
    if (!hasActiveException) {
      await prisma.orderException.create({
        data: {
          orderId: id,
          type: "DELIVERY_FAILURE",
          severity: "MEDIUM",
          note: "Created from CS shipping issue flag",
        },
      });
    }
  }

  // Sync PICKED_UP to Shopify (mark as fulfilled without tracking)
  if (
    updateData.internalStatus === "PICKED_UP" &&
    existing.internalStatus !== "PICKED_UP" &&
    existing.shopifyOrderId
  ) {
    markOrderFulfilledInShopify(existing.shopifyOrderId)
      .then((result) => {
        console.log(
          `[Pickup] Synced to Shopify for order ${id}: fulfillmentId=${result.fulfillmentId}`
        );
        return prisma.orderLog.create({
          data: {
            orderId: id,
            userId: session.user?.id,
            action: "fulfillment_pushed",
            toValue: result.fulfillmentId,
            message: `Pickup fulfillment pushed to Shopify (fulfilled without tracking)`,
            metadata: {
              shopifyFulfillmentId: result.fulfillmentId,
              reason: "picked_up",
            },
          },
        });
      })
      .catch((err) => {
        console.error(`[Pickup] Failed to sync to Shopify for order ${id}:`, err);
      });
  }

  // Sync READY_FOR_PICKUP to Shopify (sends the customer the
  // "Ready For Pickup" notification; no label/fulfillment is created)
  if (
    updateData.internalStatus === "READY_FOR_PICKUP" &&
    existing.internalStatus !== "READY_FOR_PICKUP" &&
    existing.shopifyOrderId
  ) {
    markOrderReadyForPickupInShopify(existing.shopifyOrderId)
      .then((result) => {
        console.log(
          `[Pickup] Marked ready for pickup in Shopify for order ${id}: ${result.fulfillmentOrderIds.join(", ")}`
        );
        return prisma.orderLog.create({
          data: {
            orderId: id,
            userId: session.user?.id,
            action: "ready_for_pickup",
            toValue: "READY_FOR_PICKUP",
            message: `Marked ready for pickup in Shopify (customer notified)`,
            metadata: {
              fulfillmentOrderIds: result.fulfillmentOrderIds,
            },
          },
        });
      })
      .catch((err) => {
        console.error(
          `[Pickup] Failed to mark ready for pickup in Shopify for order ${id}:`,
          err
        );
      });
  }

  // Real-time exception resolution on status change
  if (
    updateData.internalStatus &&
    updateData.internalStatus !== existing.internalStatus
  ) {
    onOrderStatusChanged(id, updateData.internalStatus).catch(() => {});
  }

  return NextResponse.json(order);
}
