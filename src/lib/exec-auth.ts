import { timingSafeEqual } from "crypto";
import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Authorizes a read-only exec request: a logged-in workbench session, or
 * `Authorization: Bearer <EXEC_API_TOKEN>` for server-to-server calls from
 * the exec view (exec.idea-max.com). Kept separate from AGENT_API_TOKEN so
 * each caller can be revoked on its own. Only wire into GET handlers.
 */
export async function isExecAuthorized(req: NextRequest): Promise<boolean> {
  const expected = process.env.EXEC_API_TOKEN;
  const header = req.headers.get("authorization") ?? "";
  if (expected && header.startsWith("Bearer ") && safeEqual(header.slice(7), expected)) {
    return true;
  }
  return Boolean(await auth());
}
