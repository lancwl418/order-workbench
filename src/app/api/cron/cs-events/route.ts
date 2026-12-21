import { NextRequest, NextResponse } from "next/server";
import { dispatchPendingCsEvents, maybeRecordDailyDigest } from "@/modules/cs";

/**
 * POST/GET /api/cron/cs-events — deliver pending customer-service events to
 * Lark and post the daily CS summary when due. The server also does this on
 * its own every few minutes (src/instrumentation.ts); this route lets an
 * external cron retry too. Protected by CRON_SECRET bearer token.
 */
async function handler(req: NextRequest) {
  const expected = process.env.CRON_SECRET;
  if (!expected || req.headers.get("authorization") !== `Bearer ${expected}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const digest = await maybeRecordDailyDigest();
  const result = await dispatchPendingCsEvents();
  return NextResponse.json({ success: true, digest, ...result, timestamp: new Date().toISOString() });
}

export const GET = handler;
export const POST = handler;
