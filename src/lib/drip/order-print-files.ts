import {
  resolveGangSheetUrls,
  isDirectImageUrl,
  type ResolvedPrintFile,
} from "./resolve-gang-sheet";

/** The subset of OrderItem the resolver needs. */
export interface PrintFileItem {
  id: string;
  title: string;
  variantTitle: string | null;
  quantity: number;
  itemType: string;
  /** Build a Gangsheet / Upload Gangsheet: quantity N = N copies of the file. */
  soldPerSheet?: boolean;
  designFileUrl: string | null;
  /** Ready Print: all gang sheets of the purchased variant (designFileUrl = first). */
  designFileUrls?: string[];
  originalDesignFileUrl: string | null;
}

/** Every design URL an item points at (a Ready Print variant can have several). */
function itemUrls(item: PrintFileItem): string[] {
  if (item.designFileUrls && item.designFileUrls.length > 0) {
    return item.designFileUrls;
  }
  return item.designFileUrl ? [item.designFileUrl] : [];
}

/** A file that a source replaced, with the order line(s) it was the file of. */
export interface ReplacedOriginal {
  url: string;
  label: string;
  itemIds: string[];
}

/** One design URL shared by one or more order items. */
export interface PrintFileSource {
  url: string;
  label: string;
  itemIds: string[];
  originalUrl: string | null;
  /**
   * Every file this source replaced, each with the lines it belonged to.
   * A gangsheet-app push points all of an order's gangsheet lines at one
   * sheet, so one source can stand in for several customer files: each of
   * them must stay visible, and on a revert each line must go back to its
   * own. `originalUrl` is only the first line's — it pairs one current file
   * with one original and says nothing about the others.
   */
  originals: ReplacedOriginal[];
  /**
   * How many copies of the sheet to print. Ready to Print gang sheets are
   * sold per sheet, so quantity 3 = three copies of the same image; every
   * other source is a single file (or a Drip page that lists its own files).
   */
  copies: number;
}

/**
 * Group order items by designFileUrl (every route that lists print files
 * did this by hand — keep one copy of the rule). Ready to Print and
 * sold-per-sheet gangsheet lines (Build a Gangsheet / Upload Gangsheet /
 * the in-house gangsheet app, flagged at ingest) add their quantity as
 * copies of the shared image — only for direct image URLs, since a page
 * URL resolves to its own file list and can't be duplicated by filename.
 * Every other line's file already contains its full print run (Transfer
 * by Size, manual reprints like order #5756), so quantity must NOT
 * multiply it.
 *
 * Exception: when SEVERAL DISTINCT gangsheet lines share one URL, that
 * file is an app merge that already lays out every line's designs and
 * quantities (e.g. #6161: six lines → one 328in sheet) — it prints once.
 * Summing line quantities there would print the whole order per line.
 * Ready to Print lines sharing a URL are the opposite case (the same
 * stock sheet re-ordered), so their quantities still add up.
 */
export function groupPrintFileSources(items: PrintFileItem[]): PrintFileSource[] {
  const byUrl = new Map<
    string,
    PrintFileSource & { soldCopies: number; hasReadyPrint: boolean }
  >();
  for (const item of items) {
    // Printed apparel is printed BY the factory — its design file is a push
    // input, not one of our print files.
    if (item.itemType === "printed_apparel") continue;
    const urls = itemUrls(item);
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      const soldPerSheet =
        item.itemType === "ready_print" ||
        (item.soldPerSheet === true && isDirectImageUrl(url));
      const baseLabel = item.variantTitle || item.title;
      const label = urls.length > 1 ? `${baseLabel} - Sheet ${i + 1}` : baseLabel;
      let source = byUrl.get(url);
      if (source) {
        if (!source.itemIds.includes(item.id)) source.itemIds.push(item.id);
        if (soldPerSheet) source.soldCopies += item.quantity;
        if (item.itemType === "ready_print") source.hasReadyPrint = true;
      } else {
        source = {
          url,
          label,
          itemIds: [item.id],
          // Original-version tracking only applies to single-sheet items;
          // a multi-sheet replacement can't be paired back to one URL.
          originalUrl: urls.length === 1 ? item.originalDesignFileUrl : null,
          originals: [],
          copies: 1,
          soldCopies: soldPerSheet ? item.quantity : 0,
          hasReadyPrint: item.itemType === "ready_print",
        };
        byUrl.set(url, source);
      }
      // The line's own file from before a replacement, listed once (under
      // its first sheet) and never when the line is back on that file.
      const original = item.originalDesignFileUrl;
      if (i === 0 && original && !urls.includes(original)) {
        const known = source.originals.find((o) => o.url === original);
        if (!known) {
          source.originals.push({ url: original, label: baseLabel, itemIds: [item.id] });
        } else if (!known.itemIds.includes(item.id)) {
          known.itemIds.push(item.id);
        }
      }
    }
  }
  // A merged sheet lays out each line's designs ONCE — the merge happens on
  // the platform, which never sees the Shopify line quantity (customers can
  // raise it in the cart after checkout starts). Make up the difference from
  // the line's own pre-merge sheet: (qty − 1) extra copies of its original
  // file (#6150: a ×2 line inside a 4-line merge). Lines without a recorded
  // original can't be made up automatically and keep printing short — the
  // qty is still visible on the order for a manual catch.
  const itemById = new Map(items.map((i) => [i.id, i]));
  const extras: (typeof byUrl extends Map<string, infer V> ? V : never)[] = [];
  for (const source of byUrl.values()) {
    if (source.hasReadyPrint || source.itemIds.length <= 1) continue;
    for (const id of source.itemIds) {
      const item = itemById.get(id);
      if (!item || item.quantity <= 1 || item.soldPerSheet !== true) continue;
      const orig = item.originalDesignFileUrl;
      if (!orig || orig === source.url || byUrl.has(orig) || !isDirectImageUrl(orig)) continue;
      extras.push({
        url: orig,
        label: `${item.variantTitle || item.title} - extra copies`,
        itemIds: [item.id],
        originalUrl: null,
        originals: [],
        copies: 1,
        soldCopies: item.quantity - 1,
        hasReadyPrint: false,
      });
    }
  }

  return [...byUrl.values(), ...extras].map(({ soldCopies, hasReadyPrint, ...src }) => ({
    ...src,
    copies:
      !hasReadyPrint && src.itemIds.length > 1 ? 1 : Math.max(1, soldCopies),
  }));
}

/**
 * Resolve one source URL to downloadable files.
 * - Ready to Print (copies > 1) and direct images → the URL itself, named
 *   `{order}-{label}.png`, repeated once per copy as `-{i} of {n}`.
 * - Transfer by Size page URLs → the gang sheets listed on the page.
 */
export async function resolvePrintFileSource(
  url: string,
  opts: { orderNum: string; label: string; copies?: number }
): Promise<ResolvedPrintFile[]> {
  const copies = Math.max(1, opts.copies ?? 1);
  if (copies === 1 && !isDirectImageUrl(url)) {
    return resolveGangSheetUrls(url);
  }
  const base = `${opts.orderNum}-${opts.label}`;
  if (copies === 1) return [{ url, filename: `${base}.png` }];
  return Array.from({ length: copies }, (_, i) => ({
    url,
    filename: `${base}-${i + 1} of ${copies}.png`,
  }));
}

/**
 * Resolve every print file for an order: grouped item sources plus the
 * order's extra print files (uploads not tied to an item).
 */
export async function resolveOrderPrintFiles(order: {
  shopifyOrderNumber: string | null;
  orderItems: PrintFileItem[];
  extraPrintFiles: unknown;
}): Promise<ResolvedPrintFile[]> {
  const orderNum = order.shopifyOrderNumber?.replace("#", "") || "";
  const files: ResolvedPrintFile[] = [];
  const seen = new Set<string>();

  for (const src of groupPrintFileSources(order.orderItems)) {
    seen.add(src.url);
    files.push(
      ...(await resolvePrintFileSource(src.url, {
        orderNum,
        label: src.label,
        copies: src.copies,
      }))
    );
  }

  // Extra files are operator uploads: already direct images with a chosen name
  for (const extra of extraPrintFilesOf(order.extraPrintFiles)) {
    if (seen.has(extra.url)) continue;
    seen.add(extra.url);
    files.push({ url: extra.url, filename: extra.filename });
  }

  return files;
}

export function extraPrintFilesOf(raw: unknown): { url: string; filename: string }[] {
  return Array.isArray(raw) ? (raw as { url: string; filename: string }[]) : [];
}
