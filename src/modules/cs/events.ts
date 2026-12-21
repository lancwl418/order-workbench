import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Customer-service events. Every CS action is recorded here first (the
 * cs_events outbox); deliverers read the outbox. Lark is the first
 * deliverer; when CS moves to its own system, that system subscribes to the
 * same stream instead of reading order columns.
 */
export const CS_EVENT_TYPES = [
  "cs.ticket_created",
  "cs.order_flagged",
  "cs.mention",
  "cs.customer_responded",
  "cs.ticket_replied",
  "cs.ticket_status",
  "cs.daily_digest",
] as const;
export type CsEventType = (typeof CS_EVENT_TYPES)[number];

/** Order fields copied into each event so consumers never need the orders table. */
export interface OrderSnapshot {
  orderId: string;
  orderNumber: string | null;
  shopifyOrderId: string | null;
  customerName: string | null;
  customerEmail: string | null;
  totalPrice: string | null;
}

export interface CsEventData {
  "cs.ticket_created": {
    ticketId: string;
    message: string;
    designLabel?: string | null;
    designImageUrl?: string | null;
    createdBy?: string | null;
  };
  "cs.order_flagged": {
    by: string;
    source: "manual" | "comment" | "designer_ticket";
    issueType?: string | null;
    priority?: number | null;
    note?: string | null;
    /** People @mentioned in the comment written with the flag (one card for both). */
    mentioned?: { name: string; email: string | null }[];
  };
  "cs.mention": {
    by: string;
    content: string;
    /** People mentioned; email (if linked) is used for a real Lark @ in the CS group. */
    mentioned?: { name: string; email: string | null }[];
    /** Older events (before group @) carried only emails. */
    mentionedEmails?: string[];
  };
  "cs.customer_responded": {
    responseType: string;
    needByDate?: string | null;
    noRush?: boolean;
    comments?: string | null;
  };
  "cs.ticket_replied": { ticketId: string; by: string; content: string };
  "cs.ticket_status": { ticketId: string; status: string; by: string };
  "cs.daily_digest": {
    date: string;
    queueOpen: number;
    ticketsOpen: number;
    oldestTicketHours: number | null;
    responsesWaiting: number;
    /** Open CS-queue orders grouped by who they sit with (see owners.ts). */
    byPerson?: {
      name: string;
      email: string | null;
      username?: string;
      orders: { orderId: string; orderNumber: string | null; raisedBy?: string | null }[];
    }[];
    unassigned?: { orderId: string; orderNumber: string | null; raisedBy?: string | null }[];
  };
}

export interface CsEventPayload<T extends CsEventType = CsEventType> {
  order: OrderSnapshot | null;
  data: CsEventData[T];
}

async function orderSnapshot(orderId: string): Promise<OrderSnapshot | null> {
  const o = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      shopifyOrderNumber: true,
      shopifyOrderId: true,
      customerName: true,
      customerEmail: true,
      totalPrice: true,
    },
  });
  if (!o) return null;
  return {
    orderId: o.id,
    orderNumber: o.shopifyOrderNumber,
    shopifyOrderId: o.shopifyOrderId,
    customerName: o.customerName,
    customerEmail: o.customerEmail,
    totalPrice: o.totalPrice ? o.totalPrice.toString() : null,
  };
}

/**
 * Record a CS event and kick delivery in the background. Never throws: a
 * notification problem must not fail the CS action that caused it.
 */
export async function recordCsEvent<T extends CsEventType>(
  type: T,
  orderId: string | null,
  data: CsEventData[T]
): Promise<void> {
  try {
    const payload: CsEventPayload<T> = {
      order: orderId ? await orderSnapshot(orderId) : null,
      data,
    };
    await prisma.csEvent.create({
      data: { type, orderId, payload: payload as unknown as Prisma.InputJsonValue },
    });
    const { dispatchPendingCsEvents } = await import("./dispatch");
    dispatchPendingCsEvents().catch((e) => console.error("[cs-events] dispatch failed:", e));
  } catch (e) {
    console.error(`[cs-events] record ${type} failed:`, e);
  }
}
