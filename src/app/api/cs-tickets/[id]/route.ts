import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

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
    const ticket = await prisma.csTicket.update({
      where: { id },
      data: { status: parsed.data.status },
    });
    return NextResponse.json(ticket);
  } catch {
    return NextResponse.json({ error: "Ticket not found" }, { status: 404 });
  }
}
