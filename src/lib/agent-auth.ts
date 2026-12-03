import { timingSafeEqual } from "crypto";
import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Authorizes a request via either a logged-in session (browser) or the
 * AGENT_API_TOKEN bearer token (headless bots, e.g. the push agent).
 * Token auth is read-only by convention: only wire this into GET handlers.
 */
export async function isAgentAuthorized(req: NextRequest): Promise<boolean> {
  const expected = process.env.AGENT_API_TOKEN;
  const header = req.headers.get("authorization") ?? "";
  if (expected && header.startsWith("Bearer ") && safeEqual(header.slice(7), expected)) {
    return true;
  }
  return Boolean(await auth());
}
