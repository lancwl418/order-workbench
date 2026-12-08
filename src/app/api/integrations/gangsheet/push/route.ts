import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rebuildBuildingGroup } from "@/lib/orders/rebuild-building-group";
import { z } from "zod";

/**
 * POST /api/integrations/gangsheet/push — the in-house gangsheet app pushes
 * the gangsheet version chosen for production (a designer version, or the
 * customer's own gangsheet to restore it).
 *
 * The order's gangsheet-app lines are found by URL: every URL those lines may
 * currently point at comes in `sourceUrls` (the lines' `_Gangsheet PNG`
 * values, earlier pushes, recorded gangsheets). ALL matching items are
 * repointed at the pushed sheets together — a designer version merges the
 * whole order onto one sheet set, so replacing only one line would leave the
 * others printing the old files. Items sharing a URL are grouped at print
 * time, so the shared sheet set prints once. Other product lines (Build a
 * Gangsheet, Ready Print, the old Transfer-by-Size pages…) never match and
 * keep their own files.
 *
 * The first push keeps the customer's file in `originalDesignFileUrl`, and
 * every push is recorded in the order's log, so the original stays visible.
 *
 * Auth: `Authorization: Bearer <GANGSHEET_PUSH_TOKEN>` (server-to-server).
 */

const pushSchema = z.object({
  shopifyOrderId: z.string().min(1),
  /** e.g. "#5922" — fallback when the ids do not line up. */
  orderName: z.string().nullish(),
  /** Designer version number; null = the customer's own gangsheet. */
  version: z.number().int().nullable(),
  sheets: z
    .array(
      z.object({
        url: z.string().url(),
        widthIn: z.number().nullish(),
        lengthIn: z.number().nullish(),
      })
    )
    .min(1),
  /** Every URL the order's gangsheet-app items may currently point at. */
  sourceUrls: z.array(z.string().min(1)).min(1),
  /** Shopify staff member who pushed, when known. */
  pushedBy: z.string().nullish(),
});

function authorized(req: NextRequest): boolean {
  const expected = process.env.GANGSHEET_PUSH_TOKEN;
  const header = req.headers.get("authorization") ?? "";
  if (!expected || !header.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice(7));
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

/** Two links to the same stored file, whatever follows the path. */
const bare = (url: string) => url.split(/[?#]/)[0];

export async function POST(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = pushSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid data", details: parsed.error.flatten() },
      { status: 400 }
    );
  }
  const { shopifyOrderId, orderName, version, sheets, sourceUrls, pushedBy } =
    parsed.data;

  const order =
    (await prisma.order.findUnique({
      where: { shopifyOrderId },
      select: { id: true, shopifyOrderNumber: true, printStatus: true },
    })) ??
    (orderName
      ? await prisma.order.findFirst({
          where: { shopifyOrderNumber: orderName },
          select: { id: true, shopifyOrderNumber: true, printStatus: true },
        })
      : null);
  if (!order) {
    return NextResponse.json({ error: "order_not_found" }, { status: 404 });
  }

  // The pushed sheets count as sources too, so pushing the same version
  // again (or pushing back and forth) still finds the items.
  const sources = new Set([...sourceUrls, ...sheets.map((s) => s.url)].map(bare));
  const pointsAtSource = (item: {
    designFileUrl: string | null;
    designFileUrls: string[];
    originalDesignFileUrl: string | null;
  }) =>
    [item.designFileUrl, ...item.designFileUrls, item.originalDesignFileUrl]
      .filter((url): url is string => !!url)
      .some((url) => sources.has(bare(url)));

  const allItems = await prisma.orderItem.findMany({
    where: { orderId: order.id },
  });
  const items = allItems.filter(pointsAtSource);
  if (items.length === 0) {
    return NextResponse.json({ error: "no_matching_items" }, { status: 404 });
  }

  const newUrls = sheets.map((s) => s.url);
  for (const item of items) {
    await prisma.orderItem.update({
      where: { id: item.id },
      data: {
        designFileUrl: newUrls[0],
        designFileUrls: newUrls.length > 1 ? newUrls : [],
        // The customer's own file stays viewable after any number of pushes.
        ...(!item.originalDesignFileUrl && item.designFileUrl
          ? { originalDesignFileUrl: item.designFileUrl }
          : {}),
        isPrinted: false,
        printedAt: null,
      },
    });
  }

  if (order.printStatus === "NONE") {
    await prisma.order.update({
      where: { id: order.id },
      data: { printStatus: "READY" },
    });
  }

  const what =
    version == null ? "customer's own gangsheet" : `designer version ${version}`;
  await prisma.orderLog.create({
    data: {
      orderId: order.id,
      action: "gangsheet_pushed",
      fromValue: [...new Set(items.map((i) => i.designFileUrl).filter(Boolean))].join(
        "\n"
      ),
      toValue: newUrls.join("\n"),
      message: `Gangsheet app pushed the ${what}${
        pushedBy ? ` (by ${pushedBy})` : ""
      } — ${items.length} item${items.length > 1 ? "s" : ""} repointed`,
      metadata: { source: "gangsheet-app", version, pushedBy: pushedBy ?? null, sheets },
    },
  });

  await rebuildBuildingGroup(order.id);

  return NextResponse.json({
    success: true,
    itemsUpdated: items.length,
    orderId: order.id,
    orderNumber: order.shopifyOrderNumber,
  });
}
