import { prisma } from "@/lib/prisma";
import { groupByOwner, ownersOf, type OpenCsItem, type OrderRef, type OwnerGroup } from "./owners";

/**
 * Open CS-queue orders grouped by who they sit with (rule in owners.ts).
 * One source for the morning Lark summary and the CS queue's per-person view.
 */
export async function loadCsOwnership(): Promise<{ groups: OwnerGroup[]; unassigned: OrderRef[] }> {
  const openOrders = await prisma.order.findMany({
    where: { csFlag: true },
    orderBy: { createdAt: "asc" },
    take: 1000,
    select: {
      id: true,
      shopifyOrderNumber: true,
      csComments: { orderBy: { createdAt: "desc" }, take: 1, select: { userId: true, mentions: true, createdAt: true } },
      orderLogs: {
        where: { action: "cs_flagged", userId: { not: null } },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { userId: true, createdAt: true },
      },
      csTickets: {
        orderBy: { createdAt: "desc" },
        select: {
          createdBy: true,
          replies: {
            where: { userId: { not: null } },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { userId: true, createdAt: true },
          },
        },
      },
    },
  });

  const items: OpenCsItem[] = openOrders.map((o) => ({
    orderId: o.id,
    orderNumber: o.shopifyOrderNumber,
    activity: [
      ...o.csComments.map((c) => ({ at: c.createdAt, userId: c.userId, mentions: c.mentions, kind: "comment" as const })),
      ...o.orderLogs.map((l) => ({ at: l.createdAt, userId: l.userId, kind: "flag" as const })),
      ...o.csTickets.flatMap((t) =>
        t.replies.map((r) => ({ at: r.createdAt, userId: r.userId, kind: "reply" as const }))
      ),
    ],
    raisedByUserId: o.orderLogs[0]?.userId ?? null,
    raisedByName: o.orderLogs[0] ? null : (o.csTickets[0]?.createdBy ?? null),
  }));
  const userIds = [
    ...new Set([
      ...items.flatMap(ownersOf),
      ...items.map((i) => i.raisedByUserId).filter((id): id is string => Boolean(id)),
    ]),
  ];
  const users = userIds.length
    ? await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, username: true, displayName: true, email: true },
      })
    : [];
  const people = new Map(
    users.map((u) => [u.id, { name: u.displayName || u.username, email: u.email, username: u.username }])
  );
  return groupByOwner(items, people);
}
