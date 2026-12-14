import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import { groupPrintFileSources } from "../src/lib/drip/order-print-files";
import { getPngDimensions } from "../src/lib/drip/png-dimensions";

/**
 * Daily order audit — the local backstop that catches anything the
 * pipeline misses. Run: npx tsx scripts/daily-order-audit.ts [days]
 * (default: last 3 days). Exits 1 when it finds problems, so a cron
 * wrapper can raise a notification.
 *
 * Checks, per recent order:
 *  - every gangsheet / ready-print line has a readable print file
 *  - file width is the 22in roll; source DPI 300 (non-300 is only a
 *    warning — the combine normalizes it — but new files should be 300)
 *  - copies in the print group match what the resolver says the line
 *    is owed (qty ×N, merged sheets once, merged ×N lines made up from
 *    their original)
 *  - factory lines (blanks / printed apparel) older than 48h with a
 *    shipping address that were never pushed
 *  - supplier pushes whose factory tracking never synced to Shopify
 *
 * And per open (BUILDING/READY) group:
 *  - duplicate rows beyond the owed copies, stale combined file,
 *    totalHeight drift
 */

const ERRORS: string[] = [];
const WARNINGS: string[] = [];

function err(msg: string) {
  ERRORS.push(msg);
  console.log("  ❌ " + msg);
}
function warn(msg: string) {
  WARNINGS.push(msg);
  console.log("  ⚠️  " + msg);
}

type ResolverItem = Parameters<typeof groupPrintFileSources>[0][number];

function toResolverItems(orderItems: {
  id: string;
  title: string;
  variantTitle: string | null;
  quantity: number;
  itemType: string;
  soldPerSheet: boolean;
  designFileUrl: string | null;
  designFileUrls: unknown;
  originalDesignFileUrl: string | null;
}[]): ResolverItem[] {
  return orderItems.map((i) => ({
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
}

async function main() {
  const days = Number(process.argv[2] ?? 3);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  console.log(`\n===== 每日订单核对 (${since.toISOString().slice(0, 10)} 起, ${days} 天) =====`);

  const orders = await prisma.order.findMany({
    where: { createdAt: { gte: since } },
    include: {
      orderItems: true,
      printGroupItems: { include: { printGroup: { select: { name: true, status: true } } } },
      supplierPushes: { include: { supplier: { select: { key: true } } } },
      shipments: { select: { trackingNumber: true, syncStatus: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  console.log(`\n--- 订单检查 (${orders.length} 单) ---`);

  for (const o of orders) {
    const num = o.shopifyOrderNumber ?? o.id;
    const printLines = o.orderItems.filter((i) => ["gangsheet", "ready_print"].includes(i.itemType));

    if (printLines.length > 0) {
      const sources = groupPrintFileSources(toResolverItems(o.orderItems));
      for (const line of printLines) {
        const urls = Array.isArray(line.designFileUrls) && (line.designFileUrls as string[]).length
          ? (line.designFileUrls as string[])
          : line.designFileUrl
            ? [line.designFileUrl]
            : [];
        if (urls.length === 0) {
          err(`${num}: 行没有打印文件 — ${line.variantTitle ?? line.title} x${line.quantity}`);
        }
      }
      for (const s of sources) {
        try {
          const d = await getPngDimensions(s.url);
          const w = d.widthPx / d.dpi;
          if (Math.abs(w - 22) > 0.3) warn(`${num}: 文件宽 ${w.toFixed(1)}in ≠ 22in — ${s.label.slice(0, 40)}`);
          if (d.dpi !== 300) warn(`${num}: 原文件 ${d.dpi}dpi (合成会归一, 但新单应为300) — ${s.url.split("/").pop()}`);
        } catch (e) {
          err(`${num}: 文件读取失败 ${s.url} — ${e instanceof Error ? e.message : e}`);
        }
        // 只核对未打印的 group:重打单会在历史 PRINTED group 里再出现一次,
        // 那不是错;打印之后份数也无从更正了。
        const openItems = o.printGroupItems.filter((g) => g.printGroup.status !== "PRINTED");
        if (openItems.length > 0) {
          const inGroup = openItems.filter((g) => g.fileUrl === s.url).length;
          if (inGroup !== s.copies)
            err(`${num}: ${s.url.split("/").pop()?.slice(0, 35)} 未打印 group 里 ${inGroup} 份, 应 ${s.copies} 份`);
        }
      }
      // 多余文件:group 里挂着、但现在不属于任何来源(被替换后残留)
      for (const gi of o.printGroupItems) {
        if (gi.printGroup.status === "PRINTED") continue;
        if (!sources.some((s) => s.url === gi.fileUrl)) {
          err(`${num}: group '${gi.printGroup.name}' 有过期/多余文件 ${gi.filename.slice(0, 40)}`);
        }
      }
    }

    // 工厂类:超过 48h 没推送(有地址才算问题)
    const factoryLines = o.orderItems.filter((i) => ["other", "printed_apparel"].includes(i.itemType));
    const ageH = (Date.now() - o.createdAt.getTime()) / 3600_000;
    const hasAddr = !!o.shippingAddress;
    if (factoryLines.length > 0 && ageH > 48 && hasAddr && o.internalStatus !== "CANCELLED") {
      const unpushed = factoryLines.filter((i) => !i.supplierOrderNo);
      if (unpushed.length > 0)
        warn(`${num}: ${unpushed.length} 行工厂件超 48h 未推送 (${unpushed.map((i) => i.sku).join(", ").slice(0, 60)})`);
    }

    // 运单同步
    for (const p of o.supplierPushes) {
      if (!p.trackingNumber) continue;
      const synced = o.shipments.some((s) => s.trackingNumber === p.trackingNumber && s.syncStatus === "SYNCED");
      if (!synced) err(`${num}: 工厂运单 ${p.trackingNumber} 未同步到 Shopify (${p.supplier.key})`);
    }
  }

  // --- 开放 group 检查 ---
  const groups = await prisma.printGroup.findMany({
    where: { status: { in: ["BUILDING", "READY"] } },
    include: { items: { include: { order: { include: { orderItems: true } } }, orderBy: { position: "asc" } } },
  });
  console.log(`\n--- 开放 group 检查 (${groups.length} 个) ---`);
  for (const g of groups) {
    const sumH = g.items.reduce((s, i) => s + i.heightInches, 0);
    if (Math.abs(sumH - g.totalHeight) > 0.5)
      err(`group '${g.name}': totalHeight ${g.totalHeight.toFixed(1)} ≠ 文件合计 ${sumH.toFixed(1)}`);
    if (g.combinedFileUrl) {
      const m = g.combinedFileUrl.match(/combined\/(\d+)-/);
      const newest = Math.max(...g.items.map((i) => i.createdAt.getTime()));
      if (m && parseInt(m[1]) < newest) err(`group '${g.name}': 合成文件过期 (之后又加过文件), 需重新合成`);
    }
    const orderMap = new Map<string, (typeof g.items)[number]["order"]>();
    for (const gi of g.items) orderMap.set(gi.orderId, gi.order);
    for (const o of orderMap.values()) {
      const sources = groupPrintFileSources(toResolverItems(o.orderItems));
      for (const s of sources) {
        const inGroup = g.items.filter((x) => x.orderId !== undefined && x.fileUrl === s.url && x.order.id === o.id).length;
        if (inGroup > 0 && inGroup !== s.copies)
          err(`group '${g.name}' ${o.shopifyOrderNumber}: ${s.url.split("/").pop()?.slice(0, 30)} ${inGroup} 份, 应 ${s.copies} 份`);
      }
    }
  }

  console.log(`\n===== 结果: ${ERRORS.length} 个错误, ${WARNINGS.length} 个警告 =====`);
  if (ERRORS.length === 0 && WARNINGS.length === 0) console.log("全部正常 ✓");
  await prisma.$disconnect();
  if (ERRORS.length > 0) process.exit(1);
}

main().catch((e) => {
  console.error("AUDIT FATAL:", e);
  process.exit(2);
});
