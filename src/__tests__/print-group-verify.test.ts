import { describe, it, expect } from "vitest";
import { expectedChunkHeights } from "@/lib/print-groups/verify";

describe("expectedChunkHeights", () => {
  it("one order, two 300dpi files → one chunk with one separator", () => {
    const r = expectedChunkHeights([
      { orderId: "a", heightPx: 3000, dpi: 300 },
      { orderId: "a", heightPx: 4500, dpi: 300 },
    ]);
    expect(r.heights).toEqual([90 + 3000 + 4500]);
  });

  it("normalizes low-DPI pieces to 300", () => {
    const r = expectedChunkHeights([{ orderId: "a", heightPx: 49704, dpi: 228 }]);
    expect(r.heights).toEqual([90 + Math.round((49704 * 300) / 228)]);
  });

  it("splits past 80000px and adds a continuation separator", () => {
    const r = expectedChunkHeights([
      { orderId: "a", heightPx: 60000, dpi: 300 },
      { orderId: "a", heightPx: 60000, dpi: 300 },
    ]);
    expect(r.heights).toEqual([90 + 60000, 90 + 60000]);
  });

  it("second order starts with its own separator", () => {
    const r = expectedChunkHeights([
      { orderId: "a", heightPx: 1000, dpi: 300 },
      { orderId: "b", heightPx: 2000, dpi: 300 },
    ]);
    expect(r.heights).toEqual([90 + 1000 + 90 + 2000]);
  });
});
