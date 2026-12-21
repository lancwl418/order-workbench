import { markdownCard, type LarkMessage } from "@/lib/lark/client";
import type { CsEventPayload, CsEventType } from "./events";

/** Where a rendered event goes and how. Pure, so it is unit-tested. */
export type CsDelivery =
  | { kind: "group"; message: LarkMessage; threadUnderTicketId?: string }
  | { kind: "people"; emails: string[]; message: LarkMessage }
  | { kind: "none"; reason: string };

const MAX_TEXT = 500;

export function clip(text: string | null | undefined, max = MAX_TEXT): string {
  const t = (text ?? "").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

const RESPONSE_LABEL: Record<string, string> = {
  RESHIP: "补发 Reship",
  REFUND: "退款 Refund",
  CONTACT_SUPPORT: "联系客服 Contact support",
};

const ISSUE_LABEL: Record<string, string> = {
  background: "背景 Background",
  image_quality: "图片质量 Image quality",
  size_issue: "尺寸 Size",
  shipping_issue: "物流 Shipping",
  design_edit: "改稿 Design edit",
  complaint: "投诉 Complaint",
  others: "其他 Others",
};

export function renderCsEvent(
  type: CsEventType,
  payload: CsEventPayload,
  appUrl: string
): CsDelivery {
  const base = appUrl.replace(/\/$/, "");
  const order = payload.order;
  const orderLabel = order?.orderNumber ? `#${order.orderNumber}` : "(order)";
  const orderLink = order ? { text: "打开订单 Open order", url: `${base}/orders/${order.orderId}` } : undefined;
  const queueLink = { text: "客服队列 CS queue", url: `${base}/cs-queue` };
  const customer = order?.customerName ? `\n客户 Customer: ${order.customerName}` : "";

  switch (type) {
    case "cs.ticket_created": {
      const d = payload.data as CsEventPayload<"cs.ticket_created">["data"];
      const lines = [
        `**订单 Order ${orderLabel}**${customer}`,
        d.createdBy ? `设计师 Designer: ${d.createdBy}` : null,
        d.designLabel ? `设计 Design: ${d.designLabel}` : null,
        "",
        clip(d.message),
        d.designImageUrl ? `\n[查看设计图 View design](${d.designImageUrl})` : null,
      ].filter((l) => l !== null);
      return {
        kind: "group",
        message: markdownCard("🎫 新设计师工单 New designer ticket", lines.join("\n"), "orange", orderLink),
      };
    }
    case "cs.order_flagged": {
      const d = payload.data as CsEventPayload<"cs.order_flagged">["data"];
      // Designer tickets already post their own card.
      if (d.source === "designer_ticket") return { kind: "none", reason: "covered_by_ticket" };
      const lines = [
        `**订单 Order ${orderLabel}**${customer}`,
        `标记人 Flagged by: ${d.by}`,
        d.issueType ? `问题 Issue: ${ISSUE_LABEL[d.issueType] ?? d.issueType}` : null,
        d.priority ? `优先级 Priority: ${"★".repeat(Math.min(d.priority, 5))}` : null,
        d.note ? `\n${clip(d.note)}` : null,
      ].filter((l) => l !== null);
      return {
        kind: "group",
        message: markdownCard("🚩 订单转客服 Order flagged for CS", lines.join("\n"), "yellow", orderLink),
      };
    }
    case "cs.mention": {
      const d = payload.data as CsEventPayload<"cs.mention">["data"];
      if (d.mentionedEmails.length === 0) return { kind: "none", reason: "no_linked_email" };
      return {
        kind: "people",
        emails: d.mentionedEmails,
        message: markdownCard(
          `💬 ${d.by} 在订单 ${orderLabel} 提到了你`,
          clip(d.content),
          "blue",
          orderLink
        ),
      };
    }
    case "cs.customer_responded": {
      const d = payload.data as CsEventPayload<"cs.customer_responded">["data"];
      const lines = [
        `**订单 Order ${orderLabel}**${customer}`,
        `客户选择 Customer chose: **${RESPONSE_LABEL[d.responseType] ?? d.responseType}**`,
        d.needByDate ? `需要日期 Need by: ${d.needByDate.slice(0, 10)}` : null,
        d.noRush ? "不急 No rush" : null,
        d.comments ? `\n${clip(d.comments)}` : null,
      ].filter((l) => l !== null);
      return {
        kind: "group",
        message: markdownCard("📨 客户回复了物流异常 Customer responded", lines.join("\n"), "turquoise", orderLink),
      };
    }
    case "cs.ticket_replied": {
      const d = payload.data as CsEventPayload<"cs.ticket_replied">["data"];
      return {
        kind: "group",
        threadUnderTicketId: d.ticketId,
        message: markdownCard(`↩️ ${d.by} 回复了工单 ${orderLabel}`, clip(d.content), "blue", orderLink),
      };
    }
    case "cs.ticket_status": {
      const d = payload.data as CsEventPayload<"cs.ticket_status">["data"];
      const resolved = d.status === "RESOLVED";
      return {
        kind: "group",
        threadUnderTicketId: d.ticketId,
        message: markdownCard(
          resolved ? `✅ 工单已解决 ${orderLabel}` : `🔄 工单重新打开 ${orderLabel}`,
          `处理人 By: ${d.by}`,
          resolved ? "green" : "orange",
          orderLink
        ),
      };
    }
    case "cs.daily_digest": {
      const d = payload.data as CsEventPayload<"cs.daily_digest">["data"];
      const oldest =
        d.oldestTicketHours == null
          ? "无 none"
          : d.oldestTicketHours >= 48
            ? `${Math.floor(d.oldestTicketHours / 24)} 天 days`
            : `${d.oldestTicketHours} 小时 hours`;
      const md = [
        `客服队列 CS queue: **${d.queueOpen}**`,
        `未结设计师工单 Open designer tickets: **${d.ticketsOpen}**`,
        `最老一单等了 Oldest ticket waiting: **${oldest}**`,
        `客户已回复待处理 Customer responses waiting: **${d.responsesWaiting}**`,
      ].join("\n");
      return { kind: "group", message: markdownCard(`☀️ 客服早报 CS daily · ${d.date}`, md, "indigo", queueLink) };
    }
  }
}
