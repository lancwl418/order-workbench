import { NextRequest, NextResponse } from "next/server";
import type { Supplier, SupplierPush } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isAgentAuthorized } from "@/lib/agent-auth";
import { FpClient, type FpOrderInfo, type FpPlaceOrderLog } from "@/lib/suppliers/fp-client";
import { RiinClient } from "@/lib/suppliers/riin-client";
import { normalizeFpStatus, creationOutcome } from "@/lib/suppliers/fp";
import { getAdapter } from "@/lib/suppliers/registry";
import { TERMINAL_ORDER_STATUSES } from "@/lib/suppliers/types";

/**
 * GET /api/agent/factory-status — LIVE factory-side status, proxied through
 * our factory credentials so headless agents never need them.
 *
 * Query params (all optional):
 *   orders       — comma list of Shopify order numbers ("#6069" or "6069")
 *   platformOids — comma list of factory-side order ids ("#6069-jjspromo")
 *   (neither)    — every active push (status unset or non-terminal), capped
 *
 * Each result carries the normalized status/delivery plus the factory's raw
 * payload (FP listOrderInfo row / Riin status+delivery rows). Read-only: the
 * cached SupplierPush rows are NOT updated — the cron sync owns that.
 *
 * Auth: session or `Authorization: Bearer <AGENT_API_TOKEN>`.
 */

const MAX_PUSHES = 100;

type PushWithRels = SupplierPush & {
  supplier: Supplier;
  order: { shopifyOrderNumber: string | null };
};

interface LiveStatus {
  orderStatus: number | null;
  orderStatusStr: string | null;
  trackingNumber: string | null;
  carrier: string | null;
  waybillUrl: string | null;
  shippedAt: string | null;
  raw: unknown;
}

function unwrap<T>(data: T[] | { list?: T[]; records?: T[] } | null | undefined): T[] {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  return data.records ?? data.list ?? [];
}

async function queryFpLive(supplier: Supplier, oids: string[]): Promise<Map<string, LiveStatus>> {
  const appKey = supplier.appKeyEnv ? process.env[supplier.appKeyEnv] : undefined;
  const secret = process.env[supplier.secretKeyEnv];
  if (!appKey || !secret) throw new Error(`supplier ${supplier.key}: appKey/secret env not set`);
  const client = new FpClient({ appKey, secret, baseUrl: supplier.baseUrl });

  const res = await client.listOrderInfo(oids, { pageIndex: 1, pageSize: Math.max(oids.length, 20) });
  const rows = new Map(unwrap<FpOrderInfo>(res.data).map((r) => [r.platformOid, r]));

  const out = new Map<string, LiveStatus>();
  const missing: string[] = [];
  for (const oid of oids) {
    const row = rows.get(oid);
    if (!row || typeof row.orderStatus !== "number") {
      missing.push(oid);
      continue;
    }
    const norm = normalizeFpStatus(row.orderStatus);
    out.set(oid, {
      orderStatus: norm.orderStatus,
      orderStatusStr: norm.orderStatusStr,
      trackingNumber: typeof row.trackingNumber === "string" && row.trackingNumber ? row.trackingNumber : null,
      carrier: typeof row.channelName === "string" && row.channelName ? row.channelName : null,
      waybillUrl: typeof row.trackingNumberPath === "string" && row.trackingNumberPath ? row.trackingNumberPath : null,
      shippedAt: typeof row.shippingTime === "string" && row.shippingTime ? row.shippingTime : null,
      raw: row,
    });
  }

  // placeOrder is asynchronous — an accepted-but-failed creation never shows
  // in listOrderInfo, so surface the creation log's failure reason instead.
  if (missing.length > 0) {
    const logRes = await client.listPlaceOrderLog(missing);
    const logs = new Map(unwrap<FpPlaceOrderLog>(logRes.data).map((l) => [l.platformOid, l]));
    for (const oid of missing) {
      const log = logs.get(oid);
      const outcome = log ? creationOutcome(log) : null;
      out.set(oid, {
        orderStatus: null,
        orderStatusStr: outcome?.failed
          ? `FP建单失败: ${outcome.reason ?? "未知原因"}`.slice(0, 180)
          : "FP无此订单记录",
        trackingNumber: null,
        carrier: null,
        waybillUrl: null,
        shippedAt: null,
        raw: log ?? null,
      });
    }
  }
  return out;
}

async function queryRiinLive(supplier: Supplier, oids: string[]): Promise<Map<string, LiveStatus>> {
  const secretKey = process.env[supplier.secretKeyEnv];
  if (!secretKey) throw new Error(`supplier ${supplier.key}: secret env not set`);
  const client = new RiinClient({ secretKey, baseUrl: supplier.baseUrl });

  const [statusRes, deliveryRes] = await Promise.all([
    client.queryOrderStatus(oids),
    client.queryOrderDelivery(oids),
  ]);
  const statusRows = new Map((statusRes.data ?? []).map((r) => [r.platformOid, r]));
  const deliveryRows = new Map((deliveryRes.data ?? []).map((r) => [r.platformOid, r]));

  const out = new Map<string, LiveStatus>();
  for (const oid of oids) {
    const st = statusRows.get(oid);
    const dv = deliveryRows.get(oid);
    if (!st && !dv) continue;
    out.set(oid, {
      orderStatus: st?.orderStatus ?? null,
      orderStatusStr: st?.orderStateStr ?? null,
      trackingNumber: dv?.trackingNumber || null,
      carrier: dv?.express || null,
      waybillUrl: dv?.waybillDataPath || null,
      shippedAt: dv?.shippingTime || null,
      raw: { status: st ?? null, delivery: dv ?? null },
    });
  }
  return out;
}

/** Fallback for adapters without a raw client here (linmiao). */
async function queryAdapterLive(supplier: Supplier, oids: string[]): Promise<Map<string, LiveStatus>> {
  const adapter = getAdapter(supplier);
  const [statuses, deliveries] = await Promise.all([
    adapter.queryStatus(oids),
    adapter.queryDelivery(oids),
  ]);
  const statusMap = new Map(statuses.map((s) => [s.platformOid, s]));
  const deliveryMap = new Map(deliveries.map((d) => [d.platformOid, d]));

  const out = new Map<string, LiveStatus>();
  for (const oid of oids) {
    const st = statusMap.get(oid);
    const dv = deliveryMap.get(oid);
    if (!st && !dv) continue;
    out.set(oid, {
      orderStatus: st?.orderStatus ?? null,
      orderStatusStr: st?.orderStatusStr ?? null,
      trackingNumber: dv?.trackingNumber ?? null,
      carrier: dv?.carrier ?? null,
      waybillUrl: dv?.waybillUrl ?? null,
      shippedAt: dv?.shippedAt ? dv.shippedAt.toISOString() : null,
      raw: { status: st ?? null, delivery: dv ?? null },
    });
  }
  return out;
}

function parseList(value: string | null): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function GET(req: NextRequest) {
  if (!(await isAgentAuthorized(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(req.url);
  const orderNumbers = parseList(url.searchParams.get("orders")).map((n) =>
    n.startsWith("#") ? n : `#${n}`
  );
  const platformOids = parseList(url.searchParams.get("platformOids"));

  const pushes = (await prisma.supplierPush.findMany({
    where:
      orderNumbers.length || platformOids.length
        ? {
            OR: [
              ...(platformOids.length ? [{ platformOid: { in: platformOids } }] : []),
              ...(orderNumbers.length
                ? [{ order: { shopifyOrderNumber: { in: orderNumbers } } }]
                : []),
            ],
          }
        : // no filter → every push still moving (unset or non-terminal status)
          { OR: [{ orderStatus: null }, { orderStatus: { notIn: TERMINAL_ORDER_STATUSES } }] },
    include: { supplier: true, order: { select: { shopifyOrderNumber: true } } },
    orderBy: { createdAt: "desc" },
    take: MAX_PUSHES,
  })) as PushWithRels[];

  if (pushes.length === 0) {
    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      results: [],
      errors: [],
      note: "no matching supplier pushes",
    });
  }

  const bySupplier = new Map<string, { supplier: Supplier; pushes: PushWithRels[] }>();
  for (const p of pushes) {
    const g = bySupplier.get(p.supplierId) ?? { supplier: p.supplier, pushes: [] };
    g.pushes.push(p);
    bySupplier.set(p.supplierId, g);
  }

  const errors: { supplier: string; error: string }[] = [];
  const liveBySupplier = new Map<string, Map<string, LiveStatus>>();

  await Promise.all(
    [...bySupplier.values()].map(async ({ supplier, pushes: group }) => {
      const oids = group.map((p) => p.platformOid);
      try {
        const live =
          supplier.adapterType === "fp"
            ? await queryFpLive(supplier, oids)
            : supplier.adapterType === "riin"
              ? await queryRiinLive(supplier, oids)
              : await queryAdapterLive(supplier, oids);
        liveBySupplier.set(supplier.id, live);
      } catch (e) {
        errors.push({
          supplier: supplier.key,
          error: e instanceof Error ? e.message : "factory query failed",
        });
      }
    })
  );

  const results = pushes.map((p) => ({
    platformOid: p.platformOid,
    orderNumber: p.order.shopifyOrderNumber,
    supplier: { key: p.supplier.key, name: p.supplier.name, adapterType: p.supplier.adapterType },
    placedAt: p.placedAt,
    pushedAt: p.pushedAt,
    cached: {
      orderStatus: p.orderStatus,
      orderStatusStr: p.orderStatusStr,
      statusSyncedAt: p.statusSyncedAt,
      trackingNumber: p.trackingNumber,
    },
    live: liveBySupplier.get(p.supplierId)?.get(p.platformOid) ?? null,
  }));

  return NextResponse.json({
    generatedAt: new Date().toISOString(),
    count: results.length,
    truncated: results.length === MAX_PUSHES,
    results,
    errors,
  });
}
