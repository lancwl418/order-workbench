import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { loadCsOwnership } from "@/modules/cs";

/** Open CS-queue items per person, for the CS queue's person filter. */
export async function GET() {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { groups, unassigned } = await loadCsOwnership();
  return NextResponse.json({
    people: groups
      .filter((g) => g.username)
      .map((g) => ({ username: g.username, name: g.name, count: g.orders.length })),
    unassigned: unassigned.length,
    // Per order: who raised it and who it sits with now (for the queue table).
    items: Object.fromEntries(
      [
        ...groups.flatMap((g) => g.orders.map((o) => [o.orderId, o.raisedBy ?? null, g.name] as const)),
        ...unassigned.map((o) => [o.orderId, o.raisedBy ?? null, null] as const),
      ].reduce((acc, [orderId, raisedBy, holder]) => {
        const cur = acc.get(orderId) ?? { raisedBy, with: [] as string[] };
        if (holder) cur.with.push(holder);
        acc.set(orderId, cur);
        return acc;
      }, new Map<string, { raisedBy: string | null; with: string[] }>())
    ),
  });
}
