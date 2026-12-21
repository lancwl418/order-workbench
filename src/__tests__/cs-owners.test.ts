import { describe, expect, it } from "vitest";
import { groupByOwner, orderIdsForOwner, ownersOf } from "@/modules/cs/owners";
import { renderCsEvent } from "@/modules/cs/lark-cards";

const t = (m: number) => new Date(Date.UTC(2026, 11, 20, 12, m));
const people = new Map([
  ["u_angel", { name: "Angel", email: "support@idea-max.com", username: "angel" }],
  ["u_lyn", { name: "Lyn", email: "design@idea-max.com", username: "lyn" }],
  ["u_rock", { name: "Rock", email: null, username: "rock" }],
]);

describe("ownersOf", () => {
  it("hands the item to the people @mentioned in the latest comment", () => {
    expect(
      ownersOf({
        orderId: "o1",
        orderNumber: "6206",
        activity: [
          { at: t(1), userId: "u_rock" },
          { at: t(5), userId: "u_angel", mentions: ["u_lyn"] },
        ],
      })
    ).toEqual(["u_lyn"]);
  });

  it("otherwise stays with whoever acted last", () => {
    expect(
      ownersOf({
        orderId: "o1",
        orderNumber: "6206",
        activity: [
          { at: t(9), userId: "u_rock" },
          { at: t(5), userId: "u_angel", mentions: ["u_lyn"] },
        ],
      })
    ).toEqual(["u_rock"]);
  });

  it("is unassigned with no person activity", () => {
    expect(ownersOf({ orderId: "o1", orderNumber: "1", activity: [] })).toEqual([]);
    expect(ownersOf({ orderId: "o1", orderNumber: "1", activity: [{ at: t(1), userId: null }] })).toEqual([]);
  });
});

describe("flag logged by the same comment", () => {
  it("keeps the comment's @ (order #6069 case)", () => {
    const at = new Date(Date.UTC(2026, 11, 10, 17, 34, 50, 125));
    expect(
      ownersOf({
        orderId: "o6069",
        orderNumber: "#6069",
        activity: [
          { at, userId: "u_linda", mentions: ["u_angel"], kind: "comment" },
          { at: new Date(at.getTime() + 47), userId: "u_linda", kind: "flag" },
        ],
      })
    ).toEqual(["u_angel"]);
  });

  it("still counts a later, separate flag", () => {
    expect(
      ownersOf({
        orderId: "o1",
        orderNumber: "1",
        activity: [
          { at: t(1), userId: "u_angel", mentions: ["u_lyn"], kind: "comment" },
          { at: t(30), userId: "u_rock", kind: "flag" },
        ],
      })
    ).toEqual(["u_rock"]);
  });
});

describe("groupByOwner", () => {
  it("groups by person, most items first, with an Unassigned bucket", () => {
    const { groups, unassigned } = groupByOwner(
      [
        { orderId: "a", orderNumber: "6201", activity: [{ at: t(1), userId: "u_angel" }] },
        { orderId: "b", orderNumber: "6202", activity: [{ at: t(1), userId: "u_lyn" }] },
        { orderId: "c", orderNumber: "6203", activity: [{ at: t(1), userId: "u_lyn" }] },
        { orderId: "d", orderNumber: "6204", activity: [] },
      ],
      people
    );
    expect(groups.map((g) => [g.name, g.orders.map((o) => o.orderNumber)])).toEqual([
      ["Lyn", ["6202", "6203"]],
      ["Angel", ["6201"]],
    ]);
    expect(unassigned.map((o) => o.orderNumber)).toEqual(["6204"]);
  });
});

describe("orderIdsForOwner", () => {
  const result = groupByOwner(
    [
      { orderId: "a", orderNumber: "6201", activity: [{ at: t(1), userId: "u_lyn" }] },
      { orderId: "b", orderNumber: "6202", activity: [] },
    ],
    people
  );
  it("finds a person's orders by username, case-insensitive", () => {
    expect(orderIdsForOwner("Lyn", result)).toEqual(["a"]);
  });
  it("handles unassigned and unknown people", () => {
    expect(orderIdsForOwner("unassigned", result)).toEqual(["b"]);
    expect(orderIdsForOwner("nobody", result)).toEqual([]);
  });
});

describe("raised by", () => {
  it("records who raised each order", () => {
    const { groups, unassigned } = groupByOwner(
      [
        {
          orderId: "a",
          orderNumber: "#6069",
          activity: [{ at: t(1), userId: "u_rock", mentions: ["u_angel"], kind: "comment" }],
          raisedByUserId: "u_rock",
        },
        { orderId: "b", orderNumber: "#6300", activity: [], raisedByName: "Designer Kim" },
      ],
      people
    );
    expect(groups[0].orders[0].raisedBy).toBe("Rock");
    expect(unassigned[0].raisedBy).toBe("Designer Kim");
  });

  it("shows it in the summary unless the holder raised it", () => {
    const d = renderCsEvent(
      "cs.daily_digest",
      {
        order: null,
        data: {
          date: "d",
          queueOpen: 2,
          ticketsOpen: 0,
          oldestTicketHours: null,
          responsesWaiting: 0,
          byPerson: [
            {
              name: "Angel",
              email: null,
              orders: [
                { orderId: "a", orderNumber: "#6069", raisedBy: "Linda Cai" },
                { orderId: "b", orderNumber: "#6017", raisedBy: "Angel" },
              ],
            },
          ],
        },
      },
      "https://wb.example.com"
    );
    const text = d.kind === "group" ? JSON.stringify(d.message.content) : "";
    expect(text).toContain("[#6069](https://wb.example.com/orders/a) (from Linda Cai)");
    expect(text).not.toContain("(from Angel)");
  });
});

describe("daily summary card", () => {
  it("lists each person's orders with an @ and links", () => {
    const d = renderCsEvent(
      "cs.daily_digest",
      {
        order: null,
        data: {
          date: "2026-12-21",
          queueOpen: 4,
          ticketsOpen: 1,
          oldestTicketHours: 5,
          responsesWaiting: 0,
          byPerson: [
            { name: "Lyn", email: "design@idea-max.com", username: "lyn", orders: [{ orderId: "b", orderNumber: "6202" }] },
            { name: "Rock", email: null, orders: [{ orderId: "c", orderNumber: "6203" }] },
          ],
          unassigned: [{ orderId: "d", orderNumber: "6204" }],
        },
      },
      "https://wb.example.com"
    );
    expect(d.kind).toBe("group");
    const text = d.kind === "group" ? JSON.stringify(d.message.content) : "";
    expect(text).toContain("CS queue: **4**");
    expect(text).toContain("<at email=design@idea-max.com></at> · [1 open](https://wb.example.com/cs-queue?owner=lyn)");
    expect(text).toContain("[#6202](https://wb.example.com/orders/b)");
    expect(text).toContain("**Rock** · 1");
    expect(text).toContain("**Unassigned** · [1 open](https://wb.example.com/cs-queue?owner=unassigned)");
  });

  it("caps long lists", () => {
    const orders = Array.from({ length: 20 }, (_, i) => ({ orderId: `o${i}`, orderNumber: String(6000 + i) }));
    const d = renderCsEvent(
      "cs.daily_digest",
      {
        order: null,
        data: { date: "x", queueOpen: 20, ticketsOpen: 0, oldestTicketHours: null, responsesWaiting: 0, byPerson: [{ name: "Angel", email: null, orders }] },
      },
      "https://wb.example.com"
    );
    expect(d.kind === "group" && JSON.stringify(d.message.content)).toContain("+5 more");
  });
});
