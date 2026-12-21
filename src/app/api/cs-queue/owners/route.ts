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
  });
}
