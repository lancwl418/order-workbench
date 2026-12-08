import { prisma } from "@/lib/prisma";
import { resolveOrderPrintFiles } from "@/lib/drip/order-print-files";
import { getPngDimensions } from "@/lib/drip/png-dimensions";

/**
 * After an order's print files changed, remake its items in the print group
 * it is being built into, so the group prints the new files instead of the
 * old ones. No-op when the order is in no BUILDING group. Shared by the
 * replace-file route and the gangsheet-app push.
 */
export async function rebuildBuildingGroup(orderId: string): Promise<void> {
  const buildingGroupItem = await prisma.printGroupItem.findFirst({
    where: {
      orderId,
      printGroup: { status: "BUILDING" },
    },
    include: { printGroup: true },
  });
  if (!buildingGroupItem) return;

  const groupId = buildingGroupItem.printGroupId;

  // Calculate old height contribution
  const oldGroupItems = await prisma.printGroupItem.findMany({
    where: { printGroupId: groupId, orderId },
  });
  const oldHeight = oldGroupItems.reduce((sum, i) => sum + i.heightInches, 0);

  // Delete old PrintGroupItems for this order
  await prisma.printGroupItem.deleteMany({
    where: { printGroupId: groupId, orderId },
  });

  // Re-resolve print files from all order items (after update)
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { shopifyOrderNumber: true },
  });
  const allOrderItems = await prisma.orderItem.findMany({
    where: { orderId },
  });
  const resolvedFiles = await resolveOrderPrintFiles({
    shopifyOrderNumber: order?.shopifyOrderNumber ?? null,
    orderItems: allOrderItems,
    extraPrintFiles: null,
  });
  if (resolvedFiles.length === 0) return;

  const filesWithDimensions = await Promise.all(
    resolvedFiles.map(async (file) => {
      try {
        const dims = await getPngDimensions(file.url);
        return { ...file, ...dims };
      } catch (e) {
        console.error(`Failed to get dimensions for ${file.url}:`, e);
        return null;
      }
    })
  );

  const validFiles = filesWithDimensions.filter(
    (f): f is NonNullable<typeof f> => f !== null
  );
  if (validFiles.length === 0) return;

  const remaining = await prisma.printGroupItem.findMany({
    where: { printGroupId: groupId },
    select: { position: true },
  });
  const maxPosition = remaining.reduce((max, r) => Math.max(max, r.position), 0);

  const newItems = validFiles.map((file, i) => ({
    printGroupId: groupId,
    orderId,
    position: maxPosition + i + 1,
    fileUrl: file.url,
    filename: file.filename,
    widthPx: file.widthPx,
    heightPx: file.heightPx,
    dpi: file.dpi,
    heightInches: file.heightInches,
  }));

  await prisma.printGroupItem.createMany({ data: newItems });

  const newHeight = validFiles.reduce((sum, f) => sum + f.heightInches, 0);

  const group = await prisma.printGroup.findUnique({ where: { id: groupId } });
  if (group) {
    await prisma.printGroup.update({
      where: { id: groupId },
      data: { totalHeight: group.totalHeight - oldHeight + newHeight },
    });
  }
}
