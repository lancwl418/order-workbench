import { describe, it, expect } from "vitest";
import { groupPrintFileSources, type PrintFileItem } from "@/lib/drip/order-print-files";

const APP_URL = "https://pub-a308da0dfd0342adba9e98a329ae7dd3.r2.dev/DS-TEST_sheet_1.png";

function line(over: Partial<PrintFileItem>): PrintFileItem {
  return {
    id: Math.random().toString(36).slice(2),
    title: "Custom DTF Transfers by Size",
    variantTitle: "22×10in · 1 design",
    quantity: 1,
    itemType: "gangsheet",
    soldPerSheet: true,
    designFileUrl: APP_URL,
    originalDesignFileUrl: null,
    ...over,
  };
}

describe("groupPrintFileSources copies", () => {
  it("one per-sheet line × qty N prints N copies (#6180)", () => {
    const [src] = groupPrintFileSources([line({ quantity: 2 })]);
    expect(src.copies).toBe(2);
  });

  it("several lines sharing one merged sheet print it once (#6161)", () => {
    const sources = groupPrintFileSources([
      line({ quantity: 1 }),
      line({ quantity: 1 }),
      line({ quantity: 2 }),
    ]);
    expect(sources).toHaveLength(1);
    expect(sources[0].copies).toBe(1);
    expect(sources[0].itemIds).toHaveLength(3);
  });

  it("ready print lines sharing a stock sheet still add their quantities", () => {
    const sources = groupPrintFileSources([
      line({ itemType: "ready_print", soldPerSheet: false, quantity: 2 }),
      line({ itemType: "ready_print", soldPerSheet: false, quantity: 3 }),
    ]);
    expect(sources[0].copies).toBe(5);
  });

  it("old-flow lines (not per-sheet) never multiply by quantity", () => {
    const [src] = groupPrintFileSources([line({ soldPerSheet: false, quantity: 5 })]);
    expect(src.copies).toBe(1);
  });

  it("a ×N line inside a merge adds N−1 copies of its own original (#6150)", () => {
    const ORIG = "https://pub-a308da0dfd0342adba9e98a329ae7dd3.r2.dev/STAGE-X_sheet_1.png";
    const sources = groupPrintFileSources([
      line({ quantity: 1 }),
      line({ quantity: 3, originalDesignFileUrl: ORIG, variantTitle: "22×9.5in · 1 design" }),
      line({ quantity: 1 }),
    ]);
    expect(sources).toHaveLength(2);
    expect(sources[0].url).toBe(APP_URL);
    expect(sources[0].copies).toBe(1);
    expect(sources[1].url).toBe(ORIG);
    expect(sources[1].copies).toBe(2);
    expect(sources[1].label).toContain("extra copies");
  });

  it("a merged ×N line with no recorded original stays at one copy", () => {
    const sources = groupPrintFileSources([line({ quantity: 2 }), line({ quantity: 1 })]);
    expect(sources).toHaveLength(1);
    expect(sources[0].copies).toBe(1);
  });
});
