import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

/** GET /api/cs-tickets?status=OPEN — designer tickets for the CS queue. */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const status = req.nextUrl.searchParams.get("status");
  const orderId = req.nextUrl.searchParams.get("orderId");
  const tickets = await prisma.csTicket.findMany({
    where: {
      ...(status ? { status } : {}),
      ...(orderId ? { orderId } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      order: {
        select: {
          id: true,
          shopifyOrderNumber: true,
          customerName: true,
          internalStatus: true,
        },
      },
      replies: {
        orderBy: { createdAt: "asc" },
        include: { user: { select: { displayName: true, username: true } } },
      },
    },
  });

  return NextResponse.json(tickets);
}
