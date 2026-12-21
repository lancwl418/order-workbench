import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { notifyAngelCsFlagged } from "@/lib/notifications";
import { recordCsEvent } from "@/modules/cs";
import { z } from "zod";

const createCommentSchema = z.object({
  content: z.string().min(1),
  attachments: z.array(z.string()).optional(),
  mentions: z.array(z.string()).optional(), // user IDs
  // Sent by the "flag for CS" dialog right after it flagged the order with
  // this comment: the flag card already carries the text and @s.
  withFlag: z.boolean().optional(),
});

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;

  const comments = await prisma.csComment.findMany({
    where: { orderId: id },
    include: {
      user: { select: { displayName: true, username: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json(comments);
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const body = await req.json();
  const parsed = createCommentSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid data", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const order = await prisma.order.findUnique({ where: { id } });
  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  const mentions = parsed.data.mentions || [];

  // Auto-set csFlag + REVIEW status when comment is added
  const needsFlag = !order.csFlag;
  const orderUpdateData: Record<string, unknown> = {
    csNote: parsed.data.content,
  };
  if (needsFlag) {
    orderUpdateData.csFlag = true;
    orderUpdateData.internalStatus = "REVIEW";
  }

  const [comment] = await prisma.$transaction([
    prisma.csComment.create({
      data: {
        orderId: id,
        userId: session.user?.id,
        content: parsed.data.content,
        attachments: parsed.data.attachments || [],
        mentions,
      },
      include: {
        user: { select: { displayName: true, username: true } },
      },
    }),
    // Denormalize latest comment + auto-flag for CS
    prisma.order.update({
      where: { id },
      data: orderUpdateData,
    }),
  ]);

  // Log csFlag change & notify Angel
  if (needsFlag) {
    await prisma.orderLog.create({
      data: {
        orderId: id,
        userId: session.user?.id,
        action: "cs_flagged",
        fromValue: order.internalStatus,
        toValue: "REVIEW",
        message: "Auto-flagged by comment",
      },
    });

    const fromName = session.user?.name || session.user?.email || "Someone";
    const orderNumber = order.shopifyOrderNumber || id.slice(0, 8);
    notifyAngelCsFlagged(id, orderNumber, session.user?.id, fromName).catch(() => {});
    void recordCsEvent("cs.order_flagged", id, {
      by: fromName,
      source: "comment",
      issueType: order.csIssueType,
      priority: order.csPriority,
      note: parsed.data.content,
    });
  }

  // Create notifications for mentioned users
  if (mentions.length > 0) {
    const fromName =
      session.user?.name || session.user?.email || "Someone";
    const orderNumber = order.shopifyOrderNumber || id.slice(0, 8);

    await prisma.notification.createMany({
      data: mentions
        .filter((uid) => uid !== session.user?.id) // don't notify yourself
        .map((uid) => ({
          userId: uid,
          type: "mention",
          message: `${fromName} mentioned you on order #${orderNumber}`,
          orderId: id,
          commentId: comment.id,
          fromUserId: session.user?.id,
        })),
    });

    // Lark: post in the CS group and @ everyone mentioned (by linked email;
    // people without one are named in plain text). Best effort: never fail
    // the comment over a notification.
    try {
      const mentioned = await prisma.user.findMany({
        where: { id: { in: mentions.filter((uid) => uid !== session.user?.id) } },
        select: { username: true, displayName: true, email: true },
      });
      const coveredByFlagCard =
        parsed.data.withFlag === true &&
        (await prisma.csEvent.findFirst({
          where: {
            type: "cs.order_flagged",
            orderId: id,
            createdAt: { gte: new Date(Date.now() - 5 * 60_000) },
            payload: { path: ["data", "note"], equals: parsed.data.content.trim() },
          },
          select: { id: true },
        })) !== null;
      if (mentioned.length > 0 && !coveredByFlagCard) {
        void recordCsEvent("cs.mention", id, {
          by: fromName,
          content: parsed.data.content,
          mentioned: mentioned.map((u) => ({ name: u.displayName || u.username, email: u.email })),
        });
      }
    } catch (e) {
      console.error("[cs-events] mention lookup failed:", e);
    }
  }

  return NextResponse.json(comment, { status: 201 });
}
