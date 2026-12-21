import { NextRequest, NextResponse } from "next/server";
import { isExecAuthorized } from "@/lib/exec-auth";
import { parsePeriod } from "@/lib/ops/period";
import { buildOpsSummary } from "@/lib/ops/summary";

export const dynamic = "force-dynamic";

/**
 * GET /api/exec/ops-summary?period=today|mtd|last — read-only operations
 * snapshot for the exec view (exec.idea-max.com) and its ops map: orders,
 * fulfillment time, print queue, labels, logistics exceptions, factory
 * pushes, customer service and gift pushes, plus a traffic-light health for
 * supply chain and customer service.
 *
 * Auth: session or `Authorization: Bearer <EXEC_API_TOKEN>`.
 */
export async function GET(req: NextRequest) {
  if (!(await isExecAuthorized(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const period = parsePeriod(req.nextUrl.searchParams.get("period"));
  const summary = await buildOpsSummary(period);
  return NextResponse.json(summary, { headers: { "Cache-Control": "no-store" } });
}
