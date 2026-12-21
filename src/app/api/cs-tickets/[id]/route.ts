import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { recordCsEvent } from "@/modules/cs";

const updateSchema = z.object({
  status: z.enum(["OPEN", "RESOLVED"]),
});

/** PATCH /api/cs-tickets/[id] — open/resolve a designer ticket. */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const parsed = updateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid data", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const before = await prisma.csTicket.findUnique({ where: { id }, select: { status: true } });
    const ticket = await prisma.csTicket.update({
      where: { id },
      data: { status: parsed.data.status },
    });
    if (before && before.status !== ticket.status) {
      void recordCsEvent("cs.ticket_status", ticket.orderId, {
        ticketId: id,
        status: ticket.status,
        by: session.user?.name || "CS",
      });
    }
    return NextResponse.json(ticket);
  } catch {
    return NextResponse.json({ error: "Ticket not found" }, { status: 404 });
  }
}
