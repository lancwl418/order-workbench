import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { REJECTED_ORDER_STATUS } from "@/lib/suppliers/types";
import { isAgentAuthorized } from "@/lib/agent-auth";

/**
 * GET /api/agent/overview — read-only whiteboard snapshot for headless agents.
 *
 * One call returns, per item category (blanks / printed apparel): the same
 * summary counts as the whiteboard pages, plus every actionable order
 * (unpushed / placed-not-pushed / partially pushed / rejected) with its items
 * and push records — rejection reasons included, which is where missing-SKU
 * information lives. Also returns open-exception counts.
 *
 * Auth: session or `Authorization: Bearer <AGENT_API_TOKEN>`.
 */

const ITEM_TYPES = ["other", "printed_apparel"] as const;
const MAX_ACTIONABLE_ORDERS = 100;

async function categorySnapshot(itemType: (typeof ITEM_TYPES)[number]) {
  const baseWhere: Prisma.OrderWhereInput = {
    orderItems: { some: { itemType } },
    pushArchivedAt: null,
  };

  // Orders with pushes that don't cover every item of this category — same
  // raw-SQL coverage check as /api/blanks-orders (itemIds is an array column).
  const partialRows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT DISTINCT oi.order_id AS id
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE oi.item_type = ${itemType}
      AND o.push_archived_at IS NULL
      AND EXISTS (SELECT 1 FROM supplier_pushes sp WHERE sp.order_id = oi.order_id)
      AND NOT EXISTS (
        SELECT 1 FROM supplier_pushes sp2
        WHERE sp2.order_id = oi.order_id AND oi.id = ANY(sp2.item_ids)
      )
  `);
  const partialIds = new Set(partialRows.map((r) => r.id));

  const [total, unpushed, placed, pushed, rejected, actionableOrders] = await Promise.all([
    prisma.order.count({ where: baseWhere }),
    prisma.order.count({ where: { ...baseWhere, supplierPushes: { none: {} } } }),
    prisma.order.count({ where: { ...baseWhere, supplierPushes: { some: { pushedAt: null } } } }),
    prisma.order.count({ where: { ...baseWhere, supplierPushes: { some: { pushedAt: { not: null } } } } }),
    prisma.order.count({
      where: { ...baseWhere, supplierPushes: { some: { orderStatus: REJECTED_ORDER_STATUS } } },
    }),
    prisma.order.findMany({
      where: {
        ...baseWhere,
        OR: [
          { supplierPushes: { none: {} } },
          { supplierPushes: { some: { pushedAt: null } } },
          { supplierPushes: { some: { orderStatus: REJECTED_ORDER_STATUS } } },
          ...(partialIds.size ? [{ id: { in: [...partialIds] } }] : []),
        ],
      },
      orderBy: { shopifyCreatedAt: "asc" },
      take: MAX_ACTIONABLE_ORDERS,
      select: {
        id: true,
        shopifyOrderNumber: true,
        customerName: true,
        shopifyCreatedAt: true,
        internalStatus: true,
        orderItems: {
          where: { itemType },
          select: {
            id: true,
            sku: true,
            title: true,
            variantTitle: true,
            quantity: true,
            vendor: true,
            supplierOrderNo: true,
            supplierPushedAt: true,
          },
        },
        supplierPushes: {
          select: {
            id: true,
            itemIds: true,
            platformOid: true,
            placedAt: true,
            pushedAt: true,
            orderStatus: true,
            orderStatusStr: true,
            rejectionStatus: true,
            lastError: true,
            trackingNumber: true,
            supplier: { select: { key: true, name: true, adapterType: true } },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    }),
  ]);

  const actionable = actionableOrders.map((o) => {
    const flags: string[] = [];
    if (o.supplierPushes.length === 0) flags.push("unpushed");
    if (o.supplierPushes.some((p) => p.pushedAt === null)) flags.push("placed_not_pushed");
    if (o.supplierPushes.some((p) => p.orderStatus === REJECTED_ORDER_STATUS)) flags.push("rejected");
    if (partialIds.has(o.id)) flags.push("partial");
    return { ...o, flags };
  });

  return {
    summary: { total, unpushed, placed, pushed, partial: partialRows.length, rejected },
    actionable,
    actionableTruncated: actionable.length === MAX_ACTIONABLE_ORDERS,
  };
}

export async function GET(req: NextRequest) {
  if (!(await isAgentAuthorized(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [blanks, printedApparel, exceptionGroups] = await Promise.all([
    categorySnapshot("other"),
    categorySnapshot("printed_apparel"),
    prisma.orderException.groupBy({
      by: ["type", "severity"],
      where: { status: { in: ["OPEN", "INVESTIGATING"] } },
      _count: true,
    }),
  ]);

  return NextResponse.json({
    generatedAt: new Date().toISOString(),
    blanks,
    printedApparel,
    openExceptions: {
      total: exceptionGroups.reduce((n, g) => n + g._count, 0),
      byType: exceptionGroups.map((g) => ({ type: g.type, severity: g.severity, count: g._count })),
    },
  });
}
