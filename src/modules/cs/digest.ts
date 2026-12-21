import { prisma } from "@/lib/prisma";
import { larkEnabled } from "@/lib/lark/client";
import { recordCsEvent } from "./events";
import { groupByOwner, ownersOf, type OpenCsItem } from "./owners";

const TZ = "America/Los_Angeles";

/** Local date (YYYY-MM-DD) and hour in the business time zone. */
export function localDateHour(now: Date, timeZone = TZ): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

/**
 * Post the CS morning summary once per local day, at or after CS_DIGEST_HOUR
 * (default 9, Los Angeles time). The digest is itself a cs_events row, which
 * is also the once-a-day guard.
 */
export async function maybeRecordDailyDigest(now = new Date()): Promise<boolean> {
  if (!larkEnabled() || !process.env.LARK_CS_CHAT_ID) return false;
  const digestHour = Number(process.env.CS_DIGEST_HOUR ?? 9);
  const { date, hour } = localDateHour(now);
  if (hour < digestHour) return false;

  const already = await prisma.csEvent.findFirst({
    where: { type: "cs.daily_digest", payload: { path: ["data", "date"], equals: date } },
    select: { id: true },
  });
  if (already) return false;

  const [queueOpen, ticketsOpen, oldest, responsesWaiting, openOrders] = await Promise.all([
    prisma.order.count({ where: { csFlag: true } }),
    prisma.csTicket.count({ where: { status: "OPEN" } }),
    prisma.csTicket.findFirst({ where: { status: "OPEN" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    prisma.exceptionResponse.count({
      where: { respondedAt: { not: null }, exception: { status: { in: ["OPEN", "INVESTIGATING"] } } },
    }),
    prisma.order.findMany({
      where: { csFlag: true },
      orderBy: { createdAt: "asc" },
      take: 500,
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
          select: {
            replies: { where: { userId: { not: null } }, orderBy: { createdAt: "desc" }, take: 1, select: { userId: true, createdAt: true } },
          },
        },
      },
    }),
  ]);

  const items: OpenCsItem[] = openOrders.map((o) => ({
    orderId: o.id,
    orderNumber: o.shopifyOrderNumber,
    activity: [
      ...o.csComments.map((c) => ({ at: c.createdAt, userId: c.userId, mentions: c.mentions })),
      ...o.orderLogs.map((l) => ({ at: l.createdAt, userId: l.userId })),
      ...o.csTickets.flatMap((t) => t.replies.map((r) => ({ at: r.createdAt, userId: r.userId }))),
    ],
  }));
  const userIds = [...new Set(items.flatMap(ownersOf))];
  const users = userIds.length
    ? await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, username: true, displayName: true, email: true },
      })
    : [];
  const people = new Map(users.map((u) => [u.id, { name: u.displayName || u.username, email: u.email }]));
  const { groups, unassigned } = groupByOwner(items, people);

  await recordCsEvent("cs.daily_digest", null, {
    date,
    queueOpen,
    ticketsOpen,
    oldestTicketHours: oldest ? Math.floor((now.getTime() - oldest.createdAt.getTime()) / 3_600_000) : null,
    responsesWaiting,
    byPerson: groups,
    unassigned,
  });
  return true;
}
