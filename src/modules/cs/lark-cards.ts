import { markdownCard, type LarkMessage } from "@/lib/lark/client";
import { CS_ISSUE_TYPE_LABELS } from "@/lib/constants";
import type { CsEventPayload, CsEventType } from "./events";
import { UNASSIGNED_OWNER } from "./owners";

/** Where a rendered event goes and how. Pure, so it is unit-tested. */
export type CsDelivery =
  | { kind: "group"; message: LarkMessage; threadUnderTicketId?: string }
  | { kind: "people"; emails: string[]; message: LarkMessage }
  | { kind: "none"; reason: string };

const MAX_TEXT = 500;
const MAX_ORDERS_PER_PERSON = 15;
const SAFE_EMAIL = /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/;

/** Real Lark @ for people with a linked email; plain name for the rest. */
function atTags(people: { name: string; email: string | null }[]): string {
  return people.map((p) => (p.email && SAFE_EMAIL.test(p.email) ? `<at email=${p.email}></at>` : p.name)).join(" ");
}

/** Shopify order names already start with "#" ("#6249"); show exactly one. */
export function orderNo(orderNumber: string): string {
  return `#${orderNumber.trim().replace(/^#+/, "")}`;
}

export function clip(text: string | null | undefined, max = MAX_TEXT): string {
  const t = (text ?? "").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

const RESPONSE_LABEL: Record<string, string> = {
  RESHIP: "Reship",
  REFUND: "Refund",
  CONTACT_SUPPORT: "Contact support",
};


export function renderCsEvent(
  type: CsEventType,
  payload: CsEventPayload,
  appUrl: string
): CsDelivery {
  const base = appUrl.replace(/\/$/, "");
  const order = payload.order;
  const orderLabel = order?.orderNumber ? orderNo(order.orderNumber) : "(order)";
  const orderLink = order ? { text: "Open order", url: `${base}/orders/${order.orderId}` } : undefined;
  const queueLink = { text: "CS queue", url: `${base}/cs-queue` };
  const customer = order?.customerName ? `\nCustomer: ${order.customerName}` : "";

  switch (type) {
    case "cs.ticket_created": {
      const d = payload.data as CsEventPayload<"cs.ticket_created">["data"];
      const lines = [
        `**Order ${orderLabel}**${customer}`,
        d.createdBy ? `Designer: ${d.createdBy}` : null,
        d.designLabel ? `Design: ${d.designLabel}` : null,
        "",
        clip(d.message),
        d.designImageUrl ? `\n[View design](${d.designImageUrl})` : null,
      ].filter((l) => l !== null);
      return {
        kind: "group",
        message: markdownCard("🎫 New designer ticket", lines.join("\n"), "orange", orderLink),
      };
    }
    case "cs.order_flagged": {
      const d = payload.data as CsEventPayload<"cs.order_flagged">["data"];
      // Designer tickets already post their own card.
      if (d.source === "designer_ticket") return { kind: "none", reason: "covered_by_ticket" };
      const lines = [
        `**Order ${orderLabel}**${customer}`,
        `Flagged by: ${d.by}`,
        d.issueType ? `Issue: ${CS_ISSUE_TYPE_LABELS[d.issueType] ?? d.issueType}` : null,
        d.priority ? `Priority: ${"★".repeat(Math.min(d.priority, 5))}` : null,
        d.mentioned?.length ? `\n${atTags(d.mentioned)}` : null,
        d.note ? `${d.mentioned?.length ? "" : "\n"}${clip(d.note)}` : null,
      ].filter((l) => l !== null);
      return {
        kind: "group",
        message: markdownCard("🚩 Order flagged for CS", lines.join("\n"), "yellow", orderLink),
      };
    }
    case "cs.mention": {
      const d = payload.data as CsEventPayload<"cs.mention">["data"];
      const people =
        d.mentioned ?? (d.mentionedEmails ?? []).map((email) => ({ name: email.split("@")[0], email }));
      if (people.length === 0) return { kind: "none", reason: "no_one_mentioned" };
      // Lark card markdown: <at email=...></at> is a real @ of that person in
      // the group. People without a linked email are named in plain text.
      const names = people.map((p) => p.name).join(", ");
      return {
        kind: "group",
        message: markdownCard(
          `💬 ${d.by} mentioned ${names} on order ${orderLabel}`,
          [atTags(people), "", clip(d.content)].join("\n"),
          "blue",
          orderLink
        ),
      };
    }
    case "cs.customer_responded": {
      const d = payload.data as CsEventPayload<"cs.customer_responded">["data"];
      const lines = [
        `**Order ${orderLabel}**${customer}`,
        `Customer chose: **${RESPONSE_LABEL[d.responseType] ?? d.responseType}**`,
        d.needByDate ? `Need by: ${d.needByDate.slice(0, 10)}` : null,
        d.noRush ? "No rush" : null,
        d.comments ? `\n${clip(d.comments)}` : null,
      ].filter((l) => l !== null);
      return {
        kind: "group",
        message: markdownCard("📨 Customer responded to a shipping issue", lines.join("\n"), "turquoise", orderLink),
      };
    }
    case "cs.ticket_replied": {
      const d = payload.data as CsEventPayload<"cs.ticket_replied">["data"];
      return {
        kind: "group",
        threadUnderTicketId: d.ticketId,
        message: markdownCard(`↩️ ${d.by} replied on ticket ${orderLabel}`, clip(d.content), "blue", orderLink),
      };
    }
    case "cs.ticket_status": {
      const d = payload.data as CsEventPayload<"cs.ticket_status">["data"];
      const resolved = d.status === "RESOLVED";
      return {
        kind: "group",
        threadUnderTicketId: d.ticketId,
        message: markdownCard(
          resolved ? `✅ Ticket resolved ${orderLabel}` : `🔄 Ticket reopened ${orderLabel}`,
          `By: ${d.by}`,
          resolved ? "green" : "orange",
          orderLink
        ),
      };
    }
    case "cs.daily_digest": {
      const d = payload.data as CsEventPayload<"cs.daily_digest">["data"];
      const oldest =
        d.oldestTicketHours == null
          ? "none"
          : d.oldestTicketHours >= 48
            ? `${Math.floor(d.oldestTicketHours / 24)} days`
            : `${d.oldestTicketHours} hours`;
      const totals = [
        `CS queue: **${d.queueOpen}**`,
        `Open designer tickets: **${d.ticketsOpen}**`,
        `Oldest ticket waiting: **${oldest}**`,
        `Customer responses waiting: **${d.responsesWaiting}**`,
      ];
      // Each order with who raised it, unless that is the person it now sits with.
      const orderLinks = (
        orders: { orderId: string; orderNumber: string | null; raisedBy?: string | null }[],
        holder?: string
      ) => {
        const shown = orders.slice(0, MAX_ORDERS_PER_PERSON).map((o) => {
          const link = `[${o.orderNumber ? orderNo(o.orderNumber) : `#${o.orderId.slice(0, 8)}`}](${base}/orders/${o.orderId})`;
          return o.raisedBy && o.raisedBy !== holder ? `${link} (from ${o.raisedBy})` : link;
        });
        const more = orders.length - shown.length;
        return shown.join(", ") + (more > 0 ? ` +${more} more` : "");
      };
      const sections: string[] = [];
      const ownerUrl = (owner: string) => `${base}/cs-queue?owner=${encodeURIComponent(owner)}`;
      for (const p of d.byPerson ?? []) {
        const who = p.email && SAFE_EMAIL.test(p.email) ? `<at email=${p.email}></at>` : `**${p.name}**`;
        const count = p.username ? `[${p.orders.length} open](${ownerUrl(p.username)})` : String(p.orders.length);
        sections.push(`${who} · ${count}\n${orderLinks(p.orders, p.name)}`);
      }
      if (d.unassigned?.length) {
        sections.push(
          `**Unassigned** · [${d.unassigned.length} open](${ownerUrl(UNASSIGNED_OWNER)})\n${orderLinks(d.unassigned)}`
        );
      }
      const md = [totals.join("\n"), ...(sections.length ? ["", "**By person**", sections.join("\n\n")] : [])].join(
        "\n"
      );
      return { kind: "group", message: markdownCard(`☀️ CS daily summary · ${d.date}`, md, "indigo", queueLink) };
    }
  }
}
