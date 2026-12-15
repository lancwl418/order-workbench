import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { verifyPrintGroup } from "@/lib/print-groups/verify";

/**
 * POST /api/print-groups/:id/verify
 *
 * Checks the group's production file against what its orders are owed
 * (copies per line, freshness, combined dimensions). Read-only.
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const result = await verifyPrintGroup(id);
  return NextResponse.json(result);
}
