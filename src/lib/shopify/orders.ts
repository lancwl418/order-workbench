import { Prisma } from "@prisma/client";
import { createShopifyRestClient } from "./client";
import type {
  ShopifyOrder,
  ShopifyLineItem,
  MappedOrder,
  MappedOrderItem,
  MappedFulfillment,
  OrderItemType,
} from "./types";
import { applyReadyPrintItems } from "./ready-print";
import { applyPrintedApparelItems } from "./printed-apparel";

/**
 * Fetch orders from Shopify REST Admin API.
 *
 * @param params.status       - Filter by order status (default: "any")
 * @param params.limit        - Number of orders per page (default: 50, max: 250)
 * @param params.sinceId      - Only return orders after the given ID
 * @param params.createdAtMin - Only return orders created after this ISO date
 * @param params.updatedAtMin - Only return orders updated after this ISO date
 */
export async function fetchOrders(params?: {
  status?: string;
  limit?: number;
  sinceId?: string;
  createdAtMin?: string;
  updatedAtMin?: string;
  fetchAll?: boolean;
}): Promise<ShopifyOrder[]> {
  const store = process.env.SHOPIFY_STORE_DOMAIN;
  const token = process.env.SHOPIFY_ACCESS_TOKEN!;
  const version = process.env.SHOPIFY_API_VERSION || "2025-01";
  const baseUrl = `https://${store}/admin/api/${version}`;

  const searchParams = new URLSearchParams({
    status: params?.status || "any",
    limit: String(Math.min(params?.limit || 250, 250)),
  });

  if (params?.sinceId) searchParams.set("since_id", params.sinceId);
  if (params?.createdAtMin) searchParams.set("created_at_min", params.createdAtMin);
  if (params?.updatedAtMin) searchParams.set("updated_at_min", params.updatedAtMin);

  const allOrders: ShopifyOrder[] = [];
  let url: string | null = `${baseUrl}/orders.json?${searchParams}`;

  while (url) {
    const res: Response = await fetch(url, {
      headers: { "X-Shopify-Access-Token": token },
    });
    if (!res.ok) throw new Error(`Shopify API error: ${res.status}`);

    const data = await res.json();
    allOrders.push(...data.orders);

    if (!params?.fetchAll) break;

    // Parse Link header for next page
    const link = res.headers.get("link");
    const nextMatch = link?.match(/<([^>]+)>;\s*rel="next"/);
    url = nextMatch ? nextMatch[1] : null;
  }

  return allOrders;
}

/**
 * Fetch a single order by its Shopify ID.
 */
export async function fetchOrderById(
  shopifyOrderId: string
): Promise<ShopifyOrder> {
  const client = createShopifyRestClient();

  const response = await client.get({
    path: `orders/${shopifyOrderId}`,
  });

  const body = response.body as { order: ShopifyOrder };
  return body.order;
}

/**
 * Transform a Shopify order into our internal Order model shape.
 * Returns the mapped order data and its line items separately
 * so they can be upserted in a transaction.
 */
export function transformShopifyOrder(shopifyOrder: ShopifyOrder): {
  order: MappedOrder;
  items: MappedOrderItem[];
  fulfillments: MappedFulfillment[];
} {
  const customer = shopifyOrder.customer;
  const shippingAddress = shopifyOrder.shipping_address || null;

  // Build customer name from customer object or shipping address
  let customerName: string | null = null;
  if (customer?.first_name || customer?.last_name) {
    customerName = [customer.first_name, customer.last_name]
      .filter(Boolean)
      .join(" ");
  } else if (shippingAddress?.name) {
    customerName = shippingAddress.name;
  }

  // Determine shipping method from ALL shipping lines. A checkout spanning
  // multiple shipping profiles produces one line per profile (e.g. the blanks
  // ship Standard while the transfers ship Express), so taking only [0] would
  // silently drop the Express line.
  const shippingLineTitles = [
    ...new Set(
      (shopifyOrder.shipping_lines ?? [])
        .map((l) => l.title)
        .filter((t): t is string => Boolean(t))
    ),
  ];
  const shippingMethod =
    shippingLineTitles.length > 0 ? shippingLineTitles.join(" + ") : null;

  // Local pickup: Shopify pickup orders have no shipping address but still
  // carry a shipping line (titled with the pickup location, e.g. "Idea Max").
  const isPickup = !shippingAddress && shippingLineTitles.length > 0;

  // Map Shopify fulfillment/financial status to internal workflow status
  const internalStatus = mapShopifyToInternalStatus(
    shopifyOrder.fulfillment_status,
    shopifyOrder.financial_status,
    shopifyOrder.cancelled_at
  );

  // Parse Shopify tags (comma-separated string) into array
  const tags = shopifyOrder.tags
    ? shopifyOrder.tags.split(",").map((t) => t.trim()).filter(Boolean)
    : [];

  const order: MappedOrder = {
    shopifyOrderId: String(shopifyOrder.id),
    shopifyOrderNumber: shopifyOrder.name,
    shopifyStatus: shopifyOrder.financial_status,
    shopifyFulfillStatus: shopifyOrder.fulfillment_status || null,
    shopifyCreatedAt: new Date(shopifyOrder.created_at),
    shopifyUpdatedAt: new Date(shopifyOrder.updated_at),
    shopifyRawJson: JSON.parse(JSON.stringify(shopifyOrder)) as Prisma.InputJsonValue,
    customerName,
    customerEmail: shopifyOrder.email || customer?.email || null,
    customerPhone:
      shopifyOrder.phone ||
      customer?.phone ||
      shippingAddress?.phone ||
      null,
    shippingAddress: shippingAddress
      ? (JSON.parse(JSON.stringify(shippingAddress)) as Prisma.InputJsonValue)
      : Prisma.JsonNull,
    totalPrice: shopifyOrder.total_price,
    currency: shopifyOrder.currency,
    shippingMethod,
    isPickup,
    internalStatus,
    tags,
    notes: shopifyOrder.note || null,
  };

  // Product IDs for print-ready URL extraction (compared as strings for safety)
  const TRANSFER_BY_SIZE_PRODUCT_IDS = [
    "9000096399595", // Custom DTF Transfers by Size
    "15469542277355", // Custom Christmas Transfers by Size (seasonal clone)
  ];
  const BUILD_A_GANGSHEET_PRODUCT_ID = "8999852835051";
  const UPLOAD_GANGSHEET_PRODUCT_ID = "9101910016235";
  const FREE_SAMPLE_PRODUCT_ID = "9385735061739";

  // For Transfer by Size: only grab one _Print Ready URL per order
  let transferBySizePrintUrl: string | null = null;

  const items: MappedOrderItem[] = shopifyOrder.line_items.map(
    (lineItem: ShopifyLineItem) => {
      let designFileUrl: string | null = null;
      let designFileUrls: string[] = [];
      let itemType: OrderItemType = "other";
      let soldPerSheet = false;
      const productId = String(lineItem.product_id || "");

      if (productId === FREE_SAMPLE_PRODUCT_ID) {
        itemType = "free_sample";
      } else if (TRANSFER_BY_SIZE_PRODUCT_IDS.includes(productId)) {
        itemType = "transfer_by_size";
        // Transfer by Size: one shared print-ready URL per order
        if (!transferBySizePrintUrl) {
          transferBySizePrintUrl = lineItem.properties
            ?.find((p) => p.name === "_Print Ready")?.value || null;
        }
        designFileUrl = transferBySizePrintUrl;
      } else if (productId === BUILD_A_GANGSHEET_PRODUCT_ID || productId === UPLOAD_GANGSHEET_PRODUCT_ID) {
        itemType = "gangsheet";
        // Build a Gangsheet / Upload Gangsheet: each line item has its own
        // URL and is sold per sheet (quantity N = N copies of the file).
        soldPerSheet = true;
        designFileUrl = lineItem.properties
          ?.find((p) => p.name === "_Print Ready File")?.value || null;
        // Upload Your Gang Sheet: the storefront's upload widget stores the
        // customer's file under the field's own label ("Upload Your Gang
        // Sheet"), never under _Print Ready File — take the first URL-valued
        // property. It is the customer's raw upload, so the orders list marks
        // such a file for checking (isCustomerUploadFile) until someone
        // replaces it with a checked print file.
        if (!designFileUrl && productId === UPLOAD_GANGSHEET_PRODUCT_ID) {
          designFileUrl = lineItem.properties
            ?.find((p) => /^https?:\/\//i.test(p.value || ""))?.value || null;
        }
      }

      // In-house gangsheet app (Transfer By Size V2): the finished sheet PNGs
      // are written straight onto the line item as `_Gangsheet PNG`, one
      // property per sheet (since Dec 15 numbered: `_Gangsheet PNG`,
      // `_Gangsheet PNG 2`, `_Gangsheet PNG 3`, … — see gangsheetPngUrls). Matched by property (not product id) so new
      // products using the app are picked up automatically. Each file is one
      // built sheet, so the line is sold per sheet — quantity N = N copies
      // (order #6180 shorted a ×2 line before this was flagged).
      if (itemType === "other") {
        const gangsheetPngs = gangsheetPngUrls(lineItem.properties ?? []);
        if (gangsheetPngs.length > 0) {
          itemType = "gangsheet";
          soldPerSheet = true;
          designFileUrl = gangsheetPngs[0];
          if (gangsheetPngs.length > 1) designFileUrls = gangsheetPngs;
        }
      }

      // Fallback: check product title for transfer-related keywords
      if (itemType === "other") {
        const titleLower = (lineItem.title || "").toLowerCase();
        if (titleLower.includes("transfer") || titleLower.includes("gang sheet") || titleLower.includes("gangsheet")) {
          itemType = "gangsheet";
        }
      }

      return {
        shopifyLineItemId: String(lineItem.id),
        title: lineItem.title,
        variantTitle: lineItem.variant_title || null,
        sku: lineItem.sku || null,
        vendor: lineItem.vendor || null,
        quantity: lineItem.quantity,
        price: lineItem.price,
        designFileUrl,
        designFileUrls,
        mockupUrl: null,
        itemType,
        soldPerSheet,
      };
    }
  );

  // Extract fulfillment/tracking data
  const fulfillments: MappedFulfillment[] = (shopifyOrder.fulfillments || [])
    .filter((f) => f.tracking_number || f.tracking_numbers?.[0])
    .map((f) => ({
      shopifyFulfillmentId: String(f.id),
      trackingNumber: f.tracking_number || f.tracking_numbers?.[0] || null,
      trackingUrl: f.tracking_url || f.tracking_urls?.[0] || null,
      carrier: f.tracking_company || null,
      status: f.status,
      shipmentStatus: f.shipment_status || null,
      shippedAt: new Date(f.created_at),
      lineItemIds: (f.line_items || []).map((li) => String(li.id)),
    }));

  return { order, items, fulfillments };
}

/**
 * transformShopifyOrder plus the async product-level passes that need data
 * the order payload doesn't carry: Ready to Print gang sheets (product tag +
 * metafield) and Printed Apparel (product type + print_image metafield +
 * variant/product image). Use this wherever items are persisted.
 */
export async function transformShopifyOrderWithProducts(
  shopifyOrder: ShopifyOrder
): Promise<ReturnType<typeof transformShopifyOrder>> {
  const result = transformShopifyOrder(shopifyOrder);
  await applyReadyPrintItems(result.items, shopifyOrder.line_items);
  await applyPrintedApparelItems(result.items, shopifyOrder.line_items);
  return result;
}

/**
 * Map Shopify fulfillment + financial status to our internal workflow status.
 *
 * Mapping logic:
 * - cancelled → CANCELLED
 * - refunded/voided → CANCELLED
 * - fulfilled → SHIPPED
 * - partial → PRINTED
 * - unfulfilled → OPEN
 */
function mapShopifyToInternalStatus(
  fulfillmentStatus: string | null,
  financialStatus: string,
  cancelledAt?: string | null
): MappedOrder["internalStatus"] {
  if (cancelledAt) return "CANCELLED";
  if (financialStatus === "refunded" || financialStatus === "voided") return "CANCELLED";

  // Fulfilled → will be refined by fulfillment webhook with actual tracking status
  // For initial sync, mark as LABEL_CREATED (tracking exists but status unknown)
  if (fulfillmentStatus === "fulfilled") return "LABEL_CREATED";

  return "OPEN";
}

const GANGSHEET_PNG_PROPERTY = /^_Gangsheet PNG(?: (\d+))?$/;

/**
 * Every sheet PNG the gangsheet app wrote on a line item, in sheet order.
 * Older orders repeat `_Gangsheet PNG`; newer ones number the extra sheets
 * (`_Gangsheet PNG 2`, `_Gangsheet PNG 3`, …). The unnumbered one is sheet 1.
 */
export function gangsheetPngUrls(properties: { name: string; value: string }[]): string[] {
  return properties
    .map((p, index) => {
      const m = GANGSHEET_PNG_PROPERTY.exec((p.name ?? "").trim());
      return m && p.value ? { url: p.value, sheet: m[1] ? Number(m[1]) : 1, index } : null;
    })
    .filter((x): x is { url: string; sheet: number; index: number } => x !== null)
    .sort((a, b) => a.sheet - b.sheet || a.index - b.index)
    .map((x) => x.url);
}
