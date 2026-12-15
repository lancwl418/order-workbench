import { prisma } from "@/lib/prisma";
import { groupPrintFileSources, type PrintFileItem } from "@/lib/drip/order-print-files";
import { getPngDimensions } from "@/lib/drip/png-dimensions";

const OUTPUT_DPI = 300;
const ORDER_MARGIN = 90;

export interface VerifyResult {
  ok: boolean;
  /** Hard problems — don't print until resolved. */
  issues: string[];
  /** Worth a glance, printing is still safe. */
  warnings: string[];
  summary: string;
}

/**
 * Verify a print group's production file against what its orders are owed:
 * every line's copies (qty ×N, merged sheets once, merged ×N lines made up
 * from their original), no stray/stale rows, the combined file fresh and —
 * for a single-PNG combine — the exact expected pixel size at 300 DPI.
 * Shared by the Verify button and the daily audit script.
 */
export async function verifyPrintGroup(groupId: string): Promise<VerifyResult> {
  const issues: string[] = [];
  const warnings: string[] = [];

  const group = await prisma.printGroup.findUnique({
    where: { id: groupId },
    include: {
      items: {
        include: { order: { include: { orderItems: true } } },
        orderBy: { position: "asc" },
      },
    },
  });
  if (!group) return { ok: false, issues: ["Group not found"], warnings, summary: "" };
  if (group.items.length === 0)
    return { ok: false, issues: ["Group has no files"], warnings, summary: "" };

  // --- copies per order ---
  const orders = new Map<string, (typeof group.items)[number]["order"]>();
  for (const it of group.items) orders.set(it.orderId, it.order);

  for (const order of orders.values()) {
    const num = order.shopifyOrderNumber ?? order.id;
    const resolverItems: PrintFileItem[] = order.orderItems.map((i) => ({
      id: i.id,
      title: i.title,
      variantTitle: i.variantTitle,
      quantity: i.quantity,
      itemType: i.itemType,
      soldPerSheet: i.soldPerSheet,
      designFileUrl: i.designFileUrl,
      designFileUrls: Array.isArray(i.designFileUrls) ? (i.designFileUrls as string[]) : [],
      originalDesignFileUrl: i.originalDesignFileUrl,
    }));
    const sources = groupPrintFileSources(resolverItems);

    for (const s of sources) {
      const inGroup = group.items.filter(
        (x) => x.orderId === order.id && x.fileUrl === s.url
      ).length;
      if (inGroup !== s.copies) {
        issues.push(
          `${num}: ${s.label.slice(0, 40)} — group has ${inGroup} cop${inGroup === 1 ? "y" : "ies"}, order is owed ${s.copies}`
        );
      }
    }
    for (const it of group.items.filter((x) => x.orderId === order.id)) {
      if (!sources.some((s) => s.url === it.fileUrl)) {
        issues.push(`${num}: stale file in group (replaced since?) — ${it.filename.slice(0, 40)}`);
      }
    }
  }

  // --- stored source dims sanity ---
  for (const it of group.items) {
    const w = it.widthPx / it.dpi;
    if (Math.abs(w - 22) > 0.3)
      warnings.push(`${it.filename.slice(0, 40)}: source width ${w.toFixed(1)}in ≠ 22in`);
  }

  // --- totalHeight drift ---
  const sumH = group.items.reduce((s, i) => s + i.heightInches, 0);
  if (Math.abs(sumH - group.totalHeight) > 0.5)
    issues.push(`totalHeight ${group.totalHeight.toFixed(1)}" ≠ files sum ${sumH.toFixed(1)}"`);

  // --- combined file ---
  if (!group.combinedFileUrl) {
    warnings.push("Not combined yet");
  } else {
    const m = group.combinedFileUrl.match(/combined\/(\d+)-/);
    const newest = Math.max(...group.items.map((i) => i.createdAt.getTime()));
    if (m && parseInt(m[1]) < newest)
      issues.push("Combined file is OLDER than the latest file added — re-combine before printing");

    if (group.combinedFileUrl.endsWith(".png")) {
      // Expected canvas: every piece normalized to 300 DPI, one separator
      // per consecutive order run.
      let separators = 0;
      let prevOrder: string | null = null;
      let expectedPx = 0;
      for (const it of group.items) {
        if (it.orderId !== prevOrder) {
          separators++;
          prevOrder = it.orderId;
        }
        expectedPx += Math.round((it.heightPx * OUTPUT_DPI) / it.dpi);
      }
      expectedPx += separators * ORDER_MARGIN;
      try {
        const d = await getPngDimensions(group.combinedFileUrl);
        if (d.dpi !== OUTPUT_DPI) issues.push(`Combined file declares ${d.dpi} DPI, expected 300`);
        const widthIn = d.widthPx / OUTPUT_DPI;
        if (Math.abs(widthIn - 22) > 0.3)
          issues.push(`Combined file is ${widthIn.toFixed(1)}in wide at 300 DPI, expected 22in`);
        // ±1px per resized piece + slack
        const tolerance = group.items.length * 2 + 10;
        if (Math.abs(d.heightPx - expectedPx) > tolerance)
          issues.push(
            `Combined file height ${(d.heightPx / OUTPUT_DPI).toFixed(1)}" ≠ expected ${(expectedPx / OUTPUT_DPI).toFixed(1)}" (files + separators at 300 DPI)`
          );
      } catch (e) {
        issues.push(`Could not read combined file header: ${e instanceof Error ? e.message : e}`);
      }
    } else {
      warnings.push("Combined file is a multi-part zip — per-part sizes not checked, copies/freshness verified");
    }
  }

  const summary = `${orders.size} order(s), ${group.items.length} file(s), ${group.totalHeight.toFixed(1)}"`;
  return { ok: issues.length === 0, issues, warnings, summary };
}
