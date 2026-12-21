import { prisma } from "@/lib/prisma";
import { larkEnabled, replyLarkMessage, sendLarkMessage, type LarkSendResult } from "@/lib/lark/client";
import { renderCsEvent } from "./lark-cards";
import type { CsEventPayload, CsEventType } from "./events";

/** Events older than this are not delivered (avoids a flood when Lark is first configured). */
export const MAX_EVENT_AGE_HOURS = 24;
export const MAX_ATTEMPTS = 5;
const BATCH = 50;

let running = false;

export interface DispatchResult {
  configured: boolean;
  delivered: number;
  failed: number;
  skipped: number;
  expired: number;
}

async function findTicketMessageId(ticketId: string): Promise<string | null> {
  const created = await prisma.csEvent.findFirst({
    where: {
      type: "cs.ticket_created",
      externalRef: { not: null },
      payload: { path: ["data", "ticketId"], equals: ticketId },
    },
    select: { externalRef: true },
  });
  return created?.externalRef ?? null;
}

/**
 * Deliver pending CS events to Lark. Safe to call concurrently and often:
 * each event is claimed with an optimistic attempts check before sending.
 */
export async function dispatchPendingCsEvents(now = new Date()): Promise<DispatchResult> {
  const result: DispatchResult = { configured: larkEnabled(), delivered: 0, failed: 0, skipped: 0, expired: 0 };
  if (!result.configured || running) return result;
  running = true;
  try {
    const cutoff = new Date(now.getTime() - MAX_EVENT_AGE_HOURS * 3_600_000);
    const expired = await prisma.csEvent.updateMany({
      where: { deliveredAt: null, skippedReason: null, createdAt: { lt: cutoff } },
      data: { skippedReason: "expired" },
    });
    result.expired = expired.count;

    const chatId = process.env.LARK_CS_CHAT_ID ?? "";
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://order-workbench.onrender.com";
    const pending = await prisma.csEvent.findMany({
      where: { deliveredAt: null, skippedReason: null, attempts: { lt: MAX_ATTEMPTS } },
      orderBy: { createdAt: "asc" },
      take: BATCH,
    });

    for (const ev of pending) {
      const claimed = await prisma.csEvent.updateMany({
        where: { id: ev.id, attempts: ev.attempts, deliveredAt: null },
        data: { attempts: { increment: 1 } },
      });
      if (claimed.count !== 1) continue;

      const delivery = renderCsEvent(ev.type as CsEventType, ev.payload as unknown as CsEventPayload, appUrl);
      let sent: LarkSendResult;
      if (delivery.kind === "none") {
        await prisma.csEvent.update({ where: { id: ev.id }, data: { skippedReason: delivery.reason } });
        result.skipped++;
        continue;
      } else if (delivery.kind === "group") {
        if (!chatId) {
          // Leave it pending (attempts counted) until the CS group is configured.
          await prisma.csEvent.update({ where: { id: ev.id }, data: { lastError: "LARK_CS_CHAT_ID not set" } });
          result.failed++;
          continue;
        }
        const parentId = delivery.threadUnderTicketId
          ? await findTicketMessageId(delivery.threadUnderTicketId)
          : null;
        sent = parentId
          ? await replyLarkMessage(parentId, delivery.message)
          : await sendLarkMessage(chatId, "chat_id", delivery.message);
      } else {
        const results = await Promise.all(
          delivery.emails.map((email) => sendLarkMessage(email, "email", delivery.message))
        );
        const errors = results.filter((r) => !r.ok).map((r) => r.error);
        sent = results.some((r) => r.ok)
          ? { ok: true, error: errors.length ? errors.join("; ") : undefined }
          : { ok: false, error: errors.join("; ") };
      }

      if (sent.ok) {
        await prisma.csEvent.update({
          where: { id: ev.id },
          data: { deliveredAt: new Date(), externalRef: sent.messageId ?? null, lastError: sent.error ?? null },
        });
        result.delivered++;
      } else {
        await prisma.csEvent.update({ where: { id: ev.id }, data: { lastError: sent.error ?? "unknown" } });
        result.failed++;
      }
    }
    return result;
  } finally {
    running = false;
  }
}
