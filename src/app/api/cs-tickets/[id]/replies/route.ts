import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { recordCsEvent } from "@/modules/cs";

const replySchema = z.object({
  content: z.string().min(1).max(10_000),
});

/**
 * POST /api/cs-tickets/[id]/replies — CS answers a designer ticket. The
 * gangsheet app reads the thread back, so the designer sees the reply there.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const parsed = replySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid data", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const ticket = await prisma.csTicket.findUnique({ where: { id } });
  if (!ticket) {
    return NextResponse.json({ error: "Ticket not found" }, { status: 404 });
  }

  const reply = await prisma.csTicketReply.create({
    data: {
      ticketId: id,
      userId: session.user?.id,
      content: parsed.data.content,
    },
    include: { user: { select: { displayName: true, username: true } } },
  });

  void recordCsEvent("cs.ticket_replied", ticket.orderId, {
    ticketId: id,
    by: reply.user?.displayName || reply.user?.username || session.user?.name || "CS",
    content: parsed.data.content,
  });

  return NextResponse.json(reply, { status: 201 });
}
