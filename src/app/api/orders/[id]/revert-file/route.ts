import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { rebuildBuildingGroup } from "@/lib/orders/rebuild-building-group";
import { revertPlan } from "@/lib/orders/revert-print-file";
import { z } from "zod";

const revertSchema = z.object({
  sourceUrl: z.string().min(1),
});

/**
 * POST /api/orders/:id/revert-file
 *
 * Puts every OrderItem pointing at the replaced file `sourceUrl` back on its
 * own original file (see revertPlan). Resets isPrinted so the lines are
 * printed again, and cascades to any BUILDING print group.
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
  const parsed = revertSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid data", details: parsed.error.flatten() },
      { status: 400 }
    );
  }
  const { sourceUrl } = parsed.data;

  const items = await prisma.orderItem.findMany({
    where: {
      orderId,
      OR: [{ designFileUrl: sourceUrl }, { designFileUrls: { has: sourceUrl } }],
    },
    select: {
      id: true,
      designFileUrl: true,
      designFileUrls: true,
      originalDesignFileUrl: true,
    },
  });
  const steps = revertPlan(items, sourceUrl);
  if (steps.length === 0) {
    return NextResponse.json(
      { error: "No matching items found" },
      { status: 404 }
    );
  }

  for (const step of steps) {
    await prisma.orderItem.update({
      where: { id: step.id },
      data: {
        designFileUrl: step.designFileUrl,
        designFileUrls: step.designFileUrls,
        isPrinted: false,
        printedAt: null,
      },
    });
  }

  const restored = [...new Set(steps.map((s) => s.designFileUrl))];
  await prisma.orderLog.create({
    data: {
      orderId,
      userId: session.user?.id,
      action: "file_replaced",
      fromValue: sourceUrl,
      toValue: restored.join("\n"),
      message: `Print file reverted to the original (${steps.length} item${
        steps.length > 1 ? "s" : ""
      }, ${restored.length} file${restored.length > 1 ? "s" : ""})`,
    },
  });

  await rebuildBuildingGroup(orderId);

  return NextResponse.json({ success: true, itemsUpdated: steps.length });
}
