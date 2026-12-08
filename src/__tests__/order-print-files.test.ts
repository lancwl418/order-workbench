import { describe, it, expect, vi, beforeEach } from "vitest";

const mockResolveGangSheetUrls = vi.fn();
vi.mock("@/lib/drip/resolve-gang-sheet", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/drip/resolve-gang-sheet")>();
  return {
    ...actual,
    resolveGangSheetUrls: (...args: unknown[]) => mockResolveGangSheetUrls(...args),
  };
});

import {
  groupPrintFileSources,
  resolvePrintFileSource,
  resolveOrderPrintFiles,
  type PrintFileItem,
} from "@/lib/drip/order-print-files";

function item(over: Partial<PrintFileItem>): PrintFileItem {
  return {
    id: "i1",
    title: "Item",
    variantTitle: null,
    quantity: 1,
    itemType: "other",
    designFileUrl: null,
    originalDesignFileUrl: null,
    ...over,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("groupPrintFileSources", () => {
  it("groups items by url and sums ready print copies", () => {
    const groups = groupPrintFileSources([
      item({ id: "a", itemType: "transfer_by_size", designFileUrl: "https://drip/page" }),
      item({ id: "b", itemType: "transfer_by_size", designFileUrl: "https://drip/page" }),
      item({ id: "c", itemType: "ready_print", quantity: 3, designFileUrl: "https://x/ready.png", title: "Russell Sprinkle" }),
      item({ id: "d", itemType: "ready_print", quantity: 2, designFileUrl: "https://x/ready.png" }),
      item({ id: "e", designFileUrl: null }),
    ]);
    expect(groups).toEqual([
      { url: "https://drip/page", label: "Item", itemIds: ["a", "b"], originalUrl: null, originals: [], copies: 1 },
      { url: "https://x/ready.png", label: "Russell Sprinkle", itemIds: ["c", "d"], originalUrl: null, originals: [], copies: 5 },
    ]);
  });

  it("multiplies sold-per-sheet builder items by quantity (direct image urls only)", () => {
    const groups = groupPrintFileSources([
      // order #5614: a builder sheet bought with quantity 2 must print twice
      item({ id: "a", itemType: "gangsheet", soldPerSheet: true, quantity: 2, title: "Custom DTF Gang Sheet Builder", variantTitle: "2 Feet", designFileUrl: "https://app.dripappsserver.com/uploads/sheet-a.png" }),
      item({ id: "b", itemType: "gangsheet", soldPerSheet: true, quantity: 1, title: "Custom DTF Gang Sheet Builder", variantTitle: "2 Feet", designFileUrl: "https://app.dripappsserver.com/uploads/sheet-b.png" }),
      // a page URL resolves to its own file list — quantity must not duplicate it
      item({ id: "c", itemType: "gangsheet", soldPerSheet: true, quantity: 3, designFileUrl: "https://drip/page" }),
    ]);
    expect(groups.map((g) => ({ url: g.url, copies: g.copies }))).toEqual([
      { url: "https://app.dripappsserver.com/uploads/sheet-a.png", copies: 2 },
      { url: "https://app.dripappsserver.com/uploads/sheet-b.png", copies: 1 },
      { url: "https://drip/page", copies: 1 },
    ]);
  });

  it("does not multiply gangsheet lines that are not sold per sheet", () => {
    // order #5756: a $0 manual reprint classified gangsheet by title fallback,
    // direct R2 image URL, quantity 2 — the file already IS the full reprint
    const groups = groupPrintFileSources([
      item({
        id: "a",
        itemType: "gangsheet",
        quantity: 2,
        title: "Custom DTF Transfers by Size 12in x 8in",
        designFileUrl: "https://pub-x.r2.dev/prints/5635-reprint.png",
      }),
    ]);
    expect(groups.map((g) => ({ url: g.url, copies: g.copies }))).toEqual([
      { url: "https://pub-x.r2.dev/prints/5635-reprint.png", copies: 1 },
    ]);
  });

  it("emits one source per sheet of a multi-sheet ready print variant", () => {
    const groups = groupPrintFileSources([
      item({
        id: "a",
        itemType: "ready_print",
        quantity: 2,
        title: "Christmas Patchwork",
        variantTitle: '9" DTF Transfers',
        designFileUrl: "https://x/sheet-1.png",
        designFileUrls: ["https://x/sheet-1.png", "https://x/sheet-2.png"],
      }),
    ]);
    expect(groups).toEqual([
      {
        url: "https://x/sheet-1.png",
        label: '9" DTF Transfers - Sheet 1',
        itemIds: ["a"],
        originalUrl: null,
        originals: [],
        copies: 2,
      },
      {
        url: "https://x/sheet-2.png",
        label: '9" DTF Transfers - Sheet 2',
        itemIds: ["a"],
        originalUrl: null,
        originals: [],
        copies: 2,
      },
    ]);
  });

  it("prefers designFileUrls over designFileUrl when both are set", () => {
    const groups = groupPrintFileSources([
      item({
        id: "a",
        itemType: "ready_print",
        designFileUrl: "https://x/stale.png",
        designFileUrls: ["https://x/current.png"],
      }),
    ]);
    expect(groups.map((g) => g.url)).toEqual(["https://x/current.png"]);
  });
});

describe("groupPrintFileSources — files a source replaced", () => {
  const CUSTOMER_1 = "https://pub-x.r2.dev/gangsheets/customer-1.png";
  const CUSTOMER_2 = "https://pub-x.r2.dev/gangsheets/customer-2.png";
  const PUSHED = "https://pub-x.r2.dev/gangsheets/version-1.png";

  it("keeps every line's own file when a push put two gangsheet lines on one sheet", () => {
    // order #6061: two Transfer by Size gangsheets, a designer version pushed
    const [group, ...rest] = groupPrintFileSources([
      item({ id: "a", itemType: "gangsheet", variantTitle: "Gangsheet A", designFileUrl: PUSHED, originalDesignFileUrl: CUSTOMER_1 }),
      item({ id: "b", itemType: "gangsheet", variantTitle: "Gangsheet B", designFileUrl: PUSHED, originalDesignFileUrl: CUSTOMER_2 }),
    ]);
    expect(rest).toEqual([]);
    expect(group.itemIds).toEqual(["a", "b"]);
    // the sheet prints once…
    expect(group.copies).toBe(1);
    // …and both replaced files are known, each with its line
    expect(group.originalUrl).toBe(CUSTOMER_1);
    expect(group.originals).toEqual([
      { url: CUSTOMER_1, label: "Gangsheet A", itemIds: ["a"] },
      { url: CUSTOMER_2, label: "Gangsheet B", itemIds: ["b"] },
    ]);
  });

  it("lists a file once when several lines had the same one", () => {
    const [group] = groupPrintFileSources([
      item({ id: "a", designFileUrl: PUSHED, originalDesignFileUrl: CUSTOMER_1 }),
      item({ id: "b", designFileUrl: PUSHED, originalDesignFileUrl: CUSTOMER_1 }),
    ]);
    expect(group.originals).toEqual([{ url: CUSTOMER_1, label: "Item", itemIds: ["a", "b"] }]);
  });

  it("knows a replaced file even when the first line of the group has none", () => {
    const [group] = groupPrintFileSources([
      item({ id: "a", designFileUrl: PUSHED }),
      item({ id: "b", variantTitle: "B", designFileUrl: PUSHED, originalDesignFileUrl: CUSTOMER_2 }),
    ]);
    expect(group.originalUrl).toBeNull();
    expect(group.originals).toEqual([{ url: CUSTOMER_2, label: "B", itemIds: ["b"] }]);
  });

  it("has none for a line that is back on its own file", () => {
    const [group] = groupPrintFileSources([
      item({ id: "a", designFileUrl: CUSTOMER_1, originalDesignFileUrl: CUSTOMER_1 }),
    ]);
    expect(group.originals).toEqual([]);
  });

  it("lists the replaced file once, under the first sheet, for a multi-sheet push", () => {
    const groups = groupPrintFileSources([
      item({
        id: "a",
        variantTitle: "A",
        designFileUrl: "https://x/v2-sheet-1.png",
        designFileUrls: ["https://x/v2-sheet-1.png", "https://x/v2-sheet-2.png"],
        originalDesignFileUrl: CUSTOMER_1,
      }),
    ]);
    expect(groups.map((g) => g.originals)).toEqual([
      [{ url: CUSTOMER_1, label: "A", itemIds: ["a"] }],
      [],
    ]);
    // pairing one current file with one original stays single-sheet only
    expect(groups.map((g) => g.originalUrl)).toEqual([null, null]);
  });
});

describe("resolvePrintFileSource", () => {
  it("repeats a ready print sheet once per copy with 'i of n' names", async () => {
    const files = await resolvePrintFileSource("https://cdn.shopify.com/files/sheet.png", {
      orderNum: "4486",
      label: "russell sprinkle",
      copies: 3,
    });
    expect(files).toEqual([
      { url: "https://cdn.shopify.com/files/sheet.png", filename: "4486-russell sprinkle-1 of 3.png" },
      { url: "https://cdn.shopify.com/files/sheet.png", filename: "4486-russell sprinkle-2 of 3.png" },
      { url: "https://cdn.shopify.com/files/sheet.png", filename: "4486-russell sprinkle-3 of 3.png" },
    ]);
    expect(mockResolveGangSheetUrls).not.toHaveBeenCalled();
  });

  it("returns a single direct image unchanged", async () => {
    expect(
      await resolvePrintFileSource("https://drip/uploads/a.png", { orderNum: "1", label: "Gang" })
    ).toEqual([{ url: "https://drip/uploads/a.png", filename: "1-Gang.png" }]);
  });

  it("resolves Transfer by Size pages through Drip", async () => {
    mockResolveGangSheetUrls.mockResolvedValue([{ url: "https://cdn/1.png", filename: "1 of 1.png" }]);
    expect(
      await resolvePrintFileSource("https://drip/page", { orderNum: "1", label: "TbS" })
    ).toEqual([{ url: "https://cdn/1.png", filename: "1 of 1.png" }]);
  });
});

describe("resolveOrderPrintFiles", () => {
  it("keeps the normal transfer files and adds the ready print set", async () => {
    mockResolveGangSheetUrls.mockResolvedValue([
      { url: "https://cdn/1.png", filename: "4486-tbs-1 of 2.png" },
      { url: "https://cdn/2.png", filename: "4486-tbs-2 of 2.png" },
    ]);
    const files = await resolveOrderPrintFiles({
      shopifyOrderNumber: "#4486",
      orderItems: [
        item({ id: "a", itemType: "transfer_by_size", designFileUrl: "https://drip/page" }),
        item({ id: "c", itemType: "ready_print", quantity: 2, designFileUrl: "https://x/ready.png", title: "Ready" }),
      ],
      extraPrintFiles: [{ url: "https://r2/extra.png", filename: "extra.png" }],
    });
    expect(files.map((f) => f.filename)).toEqual([
      "4486-tbs-1 of 2.png",
      "4486-tbs-2 of 2.png",
      "4486-Ready-1 of 2.png",
      "4486-Ready-2 of 2.png",
      "extra.png",
    ]);
  });
});
