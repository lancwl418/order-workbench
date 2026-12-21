import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { periodRange, type OpsPeriod } from "./period";
import { csHealth, supplyHealth, type Health } from "./health";

/** Open orders older than this many calendar days count as overdue. */
export const OVERDUE_DAYS = 3;

const OPEN_STATUSES = ["OPEN", "REVIEW", "LABEL_CREATED"] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface OpsSummary {
  line: "usa";
  period: OpsPeriod;
  range: { from: string; to: string };
  asOf: string;
  orders: {
    created: number;
    revenue: number;
    open: number;
    byStatus: Record<string, number>;
  };
  fulfillment: {
    shipped: number;
    avgDaysToShip: number | null;
    p90DaysToShip: number | null;
    unshippedOverdue: number;
    overdueDays: number;
  };
  print: { ready: number; inQueue: number; grouped: number; printedInPeriod: number };
  labels: { notCreated: number; syncFailed: number };
  exceptions: {
    open: number;
    byType: Record<string, number>;
    bySeverity: Record<string, number>;
    oldestOpenDays: number | null;
  };
  factory: { placedNotPushed: number; rejectedOpen: number };
  cs: {
    queueOpen: number;
    ticketsOpen: number;
    oldestTicketHours: number | null;
    customerResponsesWaiting: number;
  };
  gifts: { failed: number };
  health: { supply: Health; cs: Health };
}

function countMap<T extends Record<string, unknown>>(
  rows: (T & { _count: { _all: number } })[],
  key: keyof T
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) out[String(r[key])] = r._count._all;
  return out;
}

export async function buildOpsSummary(period: OpsPeriod, now = new Date()): Promise<OpsSummary> {
  const { from, to } = periodRange(period, now);
  const openWhere: Prisma.OrderWhereInput = { internalStatus: { in: [...OPEN_STATUSES] } };
  const openExceptionWhere: Prisma.OrderExceptionWhereInput = {
    status: { in: ["OPEN", "INVESTIGATING"] },
  };

  const [
    created,
    revenueAgg,
    byStatusRows,
    shipTimes,
    unshippedOverdue,
    printRows,
    printedInPeriod,
    labelNotCreated,
    labelSyncFailed,
    excTypeRows,
    excSevRows,
    oldestException,
    placedNotPushed,
    rejectedOpen,
    queueOpen,
    ticketsOpen,
    oldestTicket,
    responsesWaiting,
    giftsFailed,
  ] = await Promise.all([
    prisma.order.count({ where: { shopifyCreatedAt: { gte: from, lt: to } } }),
    prisma.order.aggregate({
      where: { shopifyCreatedAt: { gte: from, lt: to }, internalStatus: { not: "CANCELLED" } },
      _sum: { totalPrice: true },
    }),
    prisma.order.groupBy({ by: ["internalStatus"], _count: { _all: true } }),
    // First shipment per order shipped in the period, measured from order time.
    prisma.$queryRaw<{ shipped: bigint; avg_days: number | null; p90_days: number | null }[]>(Prisma.sql`
      WITH first_ship AS (
        SELECT s.order_id, MIN(s.shipped_at) AS shipped_at
        FROM shipments s
        GROUP BY s.order_id
      )
      SELECT COUNT(*)::bigint AS shipped,
             AVG(EXTRACT(EPOCH FROM (fs.shipped_at - o.shopify_created_at)) / 86400)::float AS avg_days,
             PERCENTILE_CONT(0.9) WITHIN GROUP (
               ORDER BY EXTRACT(EPOCH FROM (fs.shipped_at - o.shopify_created_at)) / 86400
             )::float AS p90_days
      FROM first_ship fs
      JOIN orders o ON o.id = fs.order_id
      WHERE fs.shipped_at >= ${from} AND fs.shipped_at < ${to}
        AND o.shopify_created_at IS NOT NULL
    `),
    prisma.order.count({
      where: {
        ...openWhere,
        isPickup: false,
        shopifyCreatedAt: { lt: new Date(now.getTime() - OVERDUE_DAYS * DAY_MS) },
      },
    }),
    prisma.order.groupBy({
      by: ["printStatus"],
      where: { ...openWhere, printStatus: { in: ["READY", "IN_QUEUE", "GROUPED"] } },
      _count: { _all: true },
    }),
    prisma.printLog.count({
      where: { action: "print_completed", startedAt: { gte: from, lt: to } },
    }),
    prisma.order.count({
      where: { internalStatus: { in: ["OPEN", "REVIEW"] }, isPickup: false, labelStatus: "NOT_CREATED" },
    }),
    prisma.order.count({ where: { ...openWhere, labelStatus: "SYNC_FAILED" } }),
    prisma.orderException.groupBy({ by: ["type"], where: openExceptionWhere, _count: { _all: true } }),
    prisma.orderException.groupBy({ by: ["severity"], where: openExceptionWhere, _count: { _all: true } }),
    prisma.orderException.findFirst({
      where: openExceptionWhere,
      orderBy: { detectedAt: "asc" },
      select: { detectedAt: true },
    }),
    prisma.supplierPush.count({ where: { pushedAt: null, rejectionStatus: null } }),
    prisma.supplierPush.count({ where: { rejectionStatus: { in: ["pending", "handling"] } } }),
    prisma.order.count({ where: { csFlag: true } }),
    prisma.csTicket.count({ where: { status: "OPEN" } }),
    prisma.csTicket.findFirst({
      where: { status: "OPEN" },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
    prisma.exceptionResponse.count({
      where: { respondedAt: { not: null }, exception: openExceptionWhere },
    }),
    prisma.giftOrder.count({ where: { status: "FAILED" } }),
  ]);

  const byStatus = countMap(byStatusRows, "internalStatus");
  const printByStatus = countMap(printRows, "printStatus");
  const bySeverity = countMap(excSevRows, "severity");
  const byType = countMap(excTypeRows, "type");
  const ship = shipTimes[0];
  const round1 = (n: number | null | undefined) => (n == null ? null : Math.round(n * 10) / 10);
  const oldestTicketHours = oldestTicket
    ? Math.floor((now.getTime() - oldestTicket.createdAt.getTime()) / 3_600_000)
    : null;

  const healthInput = {
    unshippedOverdue,
    openExceptionsHigh: bySeverity.HIGH ?? 0,
    factoryRejectedOpen: rejectedOpen,
    csQueueOpen: queueOpen,
    csTicketsOpen: ticketsOpen,
    csOldestTicketHours: oldestTicketHours,
  };

  return {
    line: "usa",
    period,
    range: { from: from.toISOString(), to: to.toISOString() },
    asOf: now.toISOString(),
    orders: {
      created,
      revenue: Number(revenueAgg._sum.totalPrice ?? 0),
      open: OPEN_STATUSES.reduce((n, s) => n + (byStatus[s] ?? 0), 0),
      byStatus,
    },
    fulfillment: {
      shipped: Number(ship?.shipped ?? 0),
      avgDaysToShip: round1(ship?.avg_days),
      p90DaysToShip: round1(ship?.p90_days),
      unshippedOverdue,
      overdueDays: OVERDUE_DAYS,
    },
    print: {
      ready: printByStatus.READY ?? 0,
      inQueue: printByStatus.IN_QUEUE ?? 0,
      grouped: printByStatus.GROUPED ?? 0,
      printedInPeriod,
    },
    labels: { notCreated: labelNotCreated, syncFailed: labelSyncFailed },
    exceptions: {
      open: Object.values(byType).reduce((a, b) => a + b, 0),
      byType,
      bySeverity,
      oldestOpenDays: oldestException
        ? Math.floor((now.getTime() - oldestException.detectedAt.getTime()) / DAY_MS)
        : null,
    },
    factory: { placedNotPushed, rejectedOpen },
    cs: {
      queueOpen,
      ticketsOpen,
      oldestTicketHours,
      customerResponsesWaiting: responsesWaiting,
    },
    gifts: { failed: giftsFailed },
    health: { supply: supplyHealth(healthInput), cs: csHealth(healthInput) },
  };
}
