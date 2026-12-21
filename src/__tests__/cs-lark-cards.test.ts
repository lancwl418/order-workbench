import { describe, expect, it } from "vitest";
import { clip, orderNo, renderCsEvent } from "@/modules/cs/lark-cards";
import { localDateHour } from "@/modules/cs/digest";
import type { CsEventPayload } from "@/modules/cs/events";

const order = {
  orderId: "ord_1",
  orderNumber: "6206",
  shopifyOrderId: "gid://shopify/Order/1",
  customerName: "Jane",
  customerEmail: "jane@example.com",
  totalPrice: "42.00",
};
const app = "https://wb.example.com/";

function cardText(d: ReturnType<typeof renderCsEvent>): string {
  if (d.kind === "none") return "";
  return JSON.stringify(d.message.content);
}

describe("renderCsEvent", () => {
  it("posts a new designer ticket to the CS group with an order link", () => {
    const payload: CsEventPayload = {
      order,
      data: { ticketId: "t1", message: "Background not removed", designLabel: "Logo A", createdBy: "Lyn" },
    };
    const d = renderCsEvent("cs.ticket_created", payload, app);
    expect(d.kind).toBe("group");
    const text = cardText(d);
    expect(text).toContain("#6206");
    expect(text).toContain("Background not removed");
    expect(text).toContain("https://wb.example.com/orders/ord_1");
  });

  it("skips the flag card when a designer ticket already posted one", () => {
    const d = renderCsEvent(
      "cs.order_flagged",
      { order, data: { by: "Designer", source: "designer_ticket" } },
      app
    );
    expect(d).toEqual({ kind: "none", reason: "covered_by_ticket" });
  });

  it("posts @mentions in the CS group with a real Lark @", () => {
    const d = renderCsEvent(
      "cs.mention",
      {
        order,
        data: {
          by: "Angel",
          content: "please check",
          mentioned: [
            { name: "Lyn", email: "design@idea-max.com" },
            { name: "Rock", email: null },
          ],
        },
      },
      app
    );
    expect(d.kind).toBe("group");
    const text = cardText(d);
    expect(text).toContain("<at email=design@idea-max.com></at>");
    expect(text).toContain("Rock");
    expect(text).not.toContain("<at email=null");
    expect(text).toContain("Angel mentioned Lyn, Rock");
    expect(text).toContain("please check");
  });

  it("still renders older mention events that only had emails", () => {
    const d = renderCsEvent(
      "cs.mention",
      { order, data: { by: "Angel", content: "hi", mentionedEmails: ["rob@idea-max.com"] } },
      app
    );
    expect(d.kind).toBe("group");
    expect(cardText(d)).toContain("<at email=rob@idea-max.com></at>");
  });

  it("threads replies and status changes under the ticket", () => {
    const reply = renderCsEvent("cs.ticket_replied", { order, data: { ticketId: "t1", by: "Angel", content: "done" } }, app);
    const status = renderCsEvent("cs.ticket_status", { order, data: { ticketId: "t1", status: "RESOLVED", by: "Angel" } }, app);
    expect(reply.kind === "group" && reply.threadUnderTicketId).toBe("t1");
    expect(status.kind === "group" && status.threadUnderTicketId).toBe("t1");
  });

  it("labels customer choices", () => {
    const d = renderCsEvent(
      "cs.customer_responded",
      { order, data: { responseType: "RESHIP", needByDate: "2026-12-24T00:00:00Z", noRush: false } },
      app
    );
    expect(cardText(d)).toContain("Reship");
    expect(cardText(d)).toContain("2026-12-24");
  });

  it("writes cards in English only", () => {
    const d = renderCsEvent(
      "cs.order_flagged",
      { order, data: { by: "Rob", source: "manual", issueType: "size_issue", priority: 3, note: "check" } },
      app
    );
    expect(cardText(d)).not.toMatch(/[\u4e00-\u9fff]/);
    expect(cardText(d)).toContain("Issue: Size Issue");
  });

  it("labels the new issue types", () => {
    const d = renderCsEvent(
      "cs.order_flagged",
      { order, data: { by: "Angel", source: "manual", issueType: "quality_defect" } },
      app
    );
    expect(cardText(d)).toContain("Issue: Product Quality Defect");
  });

  it("renders the daily digest without an order", () => {
    const d = renderCsEvent(
      "cs.daily_digest",
      { order: null, data: { date: "2026-12-21", queueOpen: 3, ticketsOpen: 1, oldestTicketHours: 50, responsesWaiting: 0 } },
      app
    );
    expect(cardText(d)).toContain("2 days");
  });
});

describe("helpers", () => {
  it("clips long text", () => {
    expect(clip("a".repeat(600)).length).toBe(500);
    expect(clip("  hi  ")).toBe("hi");
  });

  it("reads the Los Angeles date and hour", () => {
    expect(localDateHour(new Date("2026-12-21T17:30:00Z"))).toEqual({ date: "2026-12-21", hour: 9 });
  });
});

describe("order numbers", () => {
  it("shows exactly one #", () => {
    expect(orderNo("#6249")).toBe("#6249");
    expect(orderNo("6249")).toBe("#6249");
  });

  it("does not double the # on cards or in the summary", () => {
    const flagged = renderCsEvent(
      "cs.order_flagged",
      { order: { ...order, orderNumber: "#6249" }, data: { by: "Admin", source: "manual" } },
      app
    );
    const digest = renderCsEvent(
      "cs.daily_digest",
      {
        order: null,
        data: {
          date: "d",
          queueOpen: 1,
          ticketsOpen: 0,
          oldestTicketHours: null,
          responsesWaiting: 0,
          byPerson: [{ name: "Angel", email: null, orders: [{ orderId: "o1", orderNumber: "#6249" }] }],
        },
      },
      app
    );
    for (const d of [flagged, digest]) {
      expect(cardText(d)).toContain("#6249");
      expect(cardText(d)).not.toContain("##");
    }
  });
});

describe("flag with a comment", () => {
  it("puts the comment and real @s on the one flag card", () => {
    const d = renderCsEvent(
      "cs.order_flagged",
      {
        order: { ...order, orderNumber: "#6249" },
        data: {
          by: "Admin",
          source: "manual",
          issueType: "others",
          priority: 5,
          note: "This is only test @Angel",
          mentioned: [
            { name: "Angel", email: "support@idea-max.com" },
            { name: "Rock", email: null },
          ],
        },
      },
      app
    );
    const text = cardText(d);
    expect(text).toContain("Order #6249");
    expect(text).toContain("<at email=support@idea-max.com></at> Rock");
    expect(text).toContain("This is only test @Angel");
  });
});
