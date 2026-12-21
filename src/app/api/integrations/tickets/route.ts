import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendCustomerEmail } from "@/lib/email";
import { generateDesignerTicketEmail } from "@/lib/email-templates";
import { notifyAngelCsFlagged } from "@/lib/notifications";
import { recordCsEvent } from "@/modules/cs";
import { z } from "zod";

/**
 * Designer tickets from the in-house gangsheet app.
 *
 * POST — a designer leaves a message for customer service, optionally about
 * one design in the order. Creates a CsTicket, flags the order for CS (same
 * as a comment would), and emails the support inbox with the message, the
 * design thumbnail and the design image's own link (it works without a
 * Shopify login, unlike a link into the gangsheet app's editor).
 *
 * GET ?shopifyOrderId=… — the gangsheet app reads the order's tickets with
 * CS replies, so designers see answers without leaving the app.
 *
 * Auth: `Authorization: Bearer <GANGSHEET_PUSH_TOKEN>` (server-to-server,
 * same token as the gangsheet push).
 */

const createTicketSchema = z.object({
  shopifyOrderId: z.string().min(1),
  /** e.g. "#5922" — fallback when the ids do not line up. */
  orderName: z.string().nullish(),
  message: z.string().min(1).max(10_000),
  design: z
    .object({
      designId: z.string().min(1),
      label: z.string().nullish(),
      imageUrl: z.string().url().nullish(),
      /** Accepted from older app releases, no longer used anywhere. */
      editorUrl: z.string().url().nullish(),
    })
    .nullish(),
  /** Shopify staff member who wrote the message, when known. */
  createdBy: z.string().nullish(),
});

function authorized(req: NextRequest): boolean {
  const expected = process.env.GANGSHEET_PUSH_TOKEN;
  const header = req.headers.get("authorization") ?? "";
  if (!expected || !header.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice(7));
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

async function findOrder(shopifyOrderId: string, orderName?: string | null) {
  return (
    (await prisma.order.findUnique({
      where: { shopifyOrderId },
      select: { id: true, shopifyOrderNumber: true, csFlag: true, internalStatus: true },
    })) ??
    (orderName
      ? await prisma.order.findFirst({
          where: { shopifyOrderNumber: orderName },
          select: { id: true, shopifyOrderNumber: true, csFlag: true, internalStatus: true },
        })
      : null)
  );
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = createTicketSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid data", details: parsed.error.flatten() },
      { status: 400 }
    );
  }
  const { shopifyOrderId, orderName, message, design, createdBy } = parsed.data;

  const order = await findOrder(shopifyOrderId, orderName);
  if (!order) {
    return NextResponse.json({ error: "order_not_found" }, { status: 404 });
  }

  const needsFlag = !order.csFlag;
  const [ticket] = await prisma.$transaction([
    prisma.csTicket.create({
      data: {
        orderId: order.id,
        source: "designer",
        message,
        designId: design?.designId ?? null,
        designLabel: design?.label ?? null,
        designImageUrl: design?.imageUrl ?? null,
        createdBy: createdBy ?? null,
      },
    }),
    // Designer tickets land in the CS queue the same way comments do.
    ...(needsFlag
      ? [
          prisma.order.update({
            where: { id: order.id },
            data: { csFlag: true, internalStatus: "REVIEW" },
          }),
        ]
      : []),
  ]);

  const orderNumber = order.shopifyOrderNumber || shopifyOrderId;
  if (needsFlag) {
    await prisma.orderLog.create({
      data: {
        orderId: order.id,
        action: "cs_flagged",
        fromValue: order.internalStatus,
        toValue: "REVIEW",
        message: `Auto-flagged by designer ticket${createdBy ? ` (by ${createdBy})` : ""}`,
        metadata: { source: "gangsheet-app", ticketId: ticket.id },
      },
    });
  }
  notifyAngelCsFlagged(
    order.id,
    orderNumber,
    undefined,
    createdBy ? `Designer ${createdBy}` : "A designer"
  ).catch(() => {});

  void recordCsEvent("cs.ticket_created", order.id, {
    ticketId: ticket.id,
    message,
    designLabel: design?.label ?? null,
    designImageUrl: design?.imageUrl ?? null,
    createdBy: createdBy ?? null,
  });

  // Email the support inbox so CS sees the ticket even away from the workbench.
  const supportInbox = process.env.SUPPORT_INBOX_EMAIL || "support@idea-max.com";
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  const { subject, body } = generateDesignerTicketEmail({
    orderNumber,
    message,
    createdBy: createdBy ?? null,
    designLabel: design?.label ?? null,
    designImageUrl: design?.imageUrl ?? null,
    workbenchOrderUrl: `${appUrl}/orders/${order.id}`,
  });
  const emailed = await sendCustomerEmail(supportInbox, subject, body);
  if (emailed.success) {
    await prisma.csTicket.update({
      where: { id: ticket.id },
      data: { emailedAt: new Date() },
    });
  }

  return NextResponse.json(
    {
      success: true,
      ticketId: ticket.id,
      orderId: order.id,
      orderNumber: order.shopifyOrderNumber,
      emailed: emailed.success,
    },
    { status: 201 }
  );
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const shopifyOrderId = req.nextUrl.searchParams.get("shopifyOrderId");
  const orderName = req.nextUrl.searchParams.get("orderName");
  if (!shopifyOrderId) {
    return NextResponse.json({ error: "shopifyOrderId is required" }, { status: 400 });
  }

  const order = await findOrder(shopifyOrderId, orderName);
  if (!order) {
    // No order synced yet means no tickets either — not an error for readers.
    return NextResponse.json({ tickets: [] });
  }

  const tickets = await prisma.csTicket.findMany({
    where: { orderId: order.id },
    orderBy: { createdAt: "desc" },
    include: {
      replies: {
        orderBy: { createdAt: "asc" },
        include: { user: { select: { displayName: true, username: true } } },
      },
    },
  });

  return NextResponse.json({
    tickets: tickets.map((t) => ({
      id: t.id,
      message: t.message,
      designId: t.designId,
      designLabel: t.designLabel,
      designImageUrl: t.designImageUrl,
      status: t.status,
      createdBy: t.createdBy,
      createdAt: t.createdAt,
      replies: t.replies.map((r) => ({
        id: r.id,
        content: r.content,
        by: r.user?.displayName || r.user?.username || "Customer service",
        createdAt: r.createdAt,
      })),
    })),
  });
}
