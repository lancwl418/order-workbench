import { prisma } from "@/lib/prisma";
import { groupPrintFileSources, type PrintFileItem } from "@/lib/drip/order-print-files";
import { getPngDimensions } from "@/lib/drip/png-dimensions";
import { inspectZipPngs } from "@/lib/print-groups/zip-inspect";
import { splitIntoChunks, planContinuations, ORDER_MARGIN, type Piece } from "@/lib/combine-utils";

const OUTPUT_DPI = 300;

/**
 * Simulate exactly what the combine produces for these items (in group
 * position order): per-order separators, every piece normalized to
 * 300 DPI, 80000px chunking with continuation separators. Returns the
 * expected pixel height of each output file. Pure — unit-testable.
 */
export function expectedChunkHeights(
  items: { orderId: string; heightPx: number; dpi: number }[]
): { heights: number[]; pieceCounts: number[] } {
  const pieces: Piece[] = [];
  let prevOrder: string | null = null;
  for (const it of items) {
    if (it.orderId !== prevOrder) {
      pieces.push({ filePath: "", width: 0, height: ORDER_MARGIN, isSeparator: true, orderId: it.orderId });
      prevOrder = it.orderId;
    }
    pieces.push({
      filePath: "",
      width: 0,
      height: Math.round((it.heightPx * OUTPUT_DPI) / it.dpi),
      orderId: it.orderId,
    });
  }
  const chunks = splitIntoChunks(pieces);
  if (chunks.length > 1) {
    const plan = planContinuations(chunks, new Map());
    for (let i = plan.inserts.length - 1; i >= 0; i--) {
      const ins = plan.inserts[i];
      chunks[ins.chunkIndex].unshift({
        filePath: "",
        width: 0,
        height: ORDER_MARGIN,
        isSeparator: true,
        orderId: ins.orderId,
      });
    }
  }
  return {
    heights: chunks.map((c) => c.reduce((s, p) => s + p.height, 0)),
    pieceCounts: chunks.map((c) => c.length),
  };
}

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

    // A gangsheet line whose qty is NOT expanded into copies (old flow /
    // manual zero-price orders like #6182) — the file is assumed to carry
    // its full run; a human should confirm that's what the qty meant.
    for (const line of order.orderItems) {
      if (line.itemType === "gangsheet" && line.quantity > 1 && !line.soldPerSheet) {
        warnings.push(
          `${num}: line "${(line.variantTitle ?? line.title).slice(0, 35)}" qty ${line.quantity} prints as ONE file — confirm the file carries the full run`
        );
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

    const expected = expectedChunkHeights(group.items);
    if (group.combinedFileUrl.endsWith(".png")) {
      try {
        const d = await getPngDimensions(group.combinedFileUrl);
        if (d.dpi !== OUTPUT_DPI) issues.push(`Combined file declares ${d.dpi} DPI, expected 300`);
        const widthIn = d.widthPx / OUTPUT_DPI;
        if (Math.abs(widthIn - 22) > 0.3)
          issues.push(`Combined file is ${widthIn.toFixed(1)}in wide at 300 DPI, expected 22in`);
        const expectedPx = expected.heights.reduce((s, h) => s + h, 0);
        // ±1px per resized piece + slack
        const tolerance = group.items.length * 2 + 10;
        if (expected.heights.length !== 1) {
          issues.push(`Combined is one PNG but ${expected.heights.length} parts were expected — re-combine`);
        } else if (Math.abs(d.heightPx - expectedPx) > tolerance) {
          issues.push(
            `Combined file height ${(d.heightPx / OUTPUT_DPI).toFixed(1)}" ≠ expected ${(expectedPx / OUTPUT_DPI).toFixed(1)}" (files + separators at 300 DPI)`
          );
        }
      } catch (e) {
        issues.push(`Could not read combined file header: ${e instanceof Error ? e.message : e}`);
      }
    } else {
      // Multi-part zip: read each part's PNG header via ranged requests
      // and compare against the simulated chunking.
      try {
        const parts = await inspectZipPngs(group.combinedFileUrl);
        const byPart = parts
          .map((p) => ({ ...p, n: Number(p.name.match(/-part(\d+)\.png$/i)?.[1] ?? NaN) }))
          .sort((a, b) => (isNaN(a.n) || isNaN(b.n) ? 0 : a.n - b.n));
        if (byPart.length !== expected.heights.length) {
          issues.push(
            `Zip has ${byPart.length} sheet(s), expected ${expected.heights.length} — stale combine (files added/removed since)?`
          );
        } else {
          for (let i = 0; i < byPart.length; i++) {
            const part = byPart[i];
            if (part.dpi !== OUTPUT_DPI)
              issues.push(`${part.name}: declares ${part.dpi ?? "no"} DPI, expected 300`);
            const widthIn = part.widthPx / OUTPUT_DPI;
            if (Math.abs(widthIn - 22) > 0.3)
              issues.push(`${part.name}: ${widthIn.toFixed(1)}in wide at 300 DPI, expected 22in`);
            const tolerance = expected.pieceCounts[i] * 2 + 10;
            if (Math.abs(part.heightPx - expected.heights[i]) > tolerance)
              issues.push(
                `${part.name}: ${(part.heightPx / OUTPUT_DPI).toFixed(1)}" ≠ expected ${(expected.heights[i] / OUTPUT_DPI).toFixed(1)}"`
              );
          }
        }
      } catch (e) {
        warnings.push(
          `Zip could not be inspected (${e instanceof Error ? e.message : e}) — copies/freshness verified, part sizes not`
        );
      }
    }
  }

  const summary = `${orders.size} order(s), ${group.items.length} file(s), ${group.totalHeight.toFixed(1)}"`;
  return { ok: issues.length === 0, issues, warnings, summary };
}
