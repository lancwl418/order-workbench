import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { rebuildBuildingGroup } from "@/lib/orders/rebuild-building-group";
import { z } from "zod";

const replaceSchema = z.object({
  sourceUrl: z.string().min(1),
  newUrl: z.string().min(1),
});

/**
 * POST /api/orders/:id/replace-file
 *
 * Replaces the designFileUrl on all OrderItems sharing the given sourceUrl.
 * Preserves the original URL on first replacement.
 * Cascades to any BUILDING print group.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id: orderId } = await params;
  const body = await req.json();
  const parsed = replaceSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid data", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { sourceUrl, newUrl } = parsed.data;

  // Find all OrderItems on this order pointing at the given URL — either as
  // their designFileUrl or as one sheet of a multi-sheet Ready Print variant
  const items = await prisma.orderItem.findMany({
    where: {
      orderId,
      OR: [{ designFileUrl: sourceUrl }, { designFileUrls: { has: sourceUrl } }],
    },
  });

  if (items.length === 0) {
    return NextResponse.json(
      { error: "No matching items found" },
      { status: 404 }
    );
  }

  // Update all matching items, preserving original on first replacement
  // Reset isPrinted so they are re-printed with the new file
  for (const item of items) {
    const originalFields =
      !item.originalDesignFileUrl && item.designFileUrl
        ? { originalDesignFileUrl: item.designFileUrl }
        : {};

    // Swap the matching sheet within a multi-sheet list; keep designFileUrl
    // mirroring the first sheet
    const newUrls = item.designFileUrls.map((u) => (u === sourceUrl ? newUrl : u));
    const newPrimary =
      newUrls.length > 0
        ? newUrls[0]
        : item.designFileUrl === sourceUrl
          ? newUrl
          : item.designFileUrl;

    await prisma.orderItem.update({
      where: { id: item.id },
      data: {
        designFileUrl: newPrimary,
        designFileUrls: newUrls,
        ...originalFields,
        isPrinted: false,
        printedAt: null,
      },
    });
  }

  // If the order had no print files before, set printStatus to READY
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { shopifyOrderNumber: true, printStatus: true },
  });
  if (order?.printStatus === "NONE") {
    await prisma.order.update({
      where: { id: orderId },
      data: { printStatus: "READY" },
    });
  }

  // Log the change
  await prisma.orderLog.create({
    data: {
      orderId,
      userId: session.user?.id,
      action: "file_replaced",
      fromValue: sourceUrl,
      toValue: newUrl,
      message: `Print file replaced (${items.length} item${items.length > 1 ? "s" : ""})`,
    },
  });

  // Cascade to BUILDING print group if applicable
  await rebuildBuildingGroup(orderId);

  return NextResponse.json({ success: true, itemsUpdated: items.length });
}
