import { describe, it, expect } from "vitest";
import { revertPlan, type RevertableItem } from "@/lib/orders/revert-print-file";

const CUSTOMER_1 = "https://pub-x.r2.dev/gangsheets/customer-1.png";
const CUSTOMER_2 = "https://pub-x.r2.dev/gangsheets/customer-2.png";
const PUSHED = "https://pub-x.r2.dev/gangsheets/version-1.png";

function item(over: Partial<RevertableItem>): RevertableItem {
  return { id: "i", designFileUrl: null, designFileUrls: [], originalDesignFileUrl: null, ...over };
}

describe("revertPlan", () => {
  it("sends each line back to its own file, not all of them to the first line's", () => {
    // order #6061: a push put both gangsheet lines on one sheet
    expect(
      revertPlan(
        [
          item({ id: "a", designFileUrl: PUSHED, originalDesignFileUrl: CUSTOMER_1 }),
          item({ id: "b", designFileUrl: PUSHED, originalDesignFileUrl: CUSTOMER_2 }),
        ],
        PUSHED
      )
    ).toEqual([
      { id: "a", designFileUrl: CUSTOMER_1, designFileUrls: [] },
      { id: "b", designFileUrl: CUSTOMER_2, designFileUrls: [] },
    ]);
  });

  it("keeps a one-sheet list in step with the file", () => {
    expect(
      revertPlan(
        [item({ id: "a", designFileUrl: PUSHED, designFileUrls: [PUSHED], originalDesignFileUrl: CUSTOMER_1 })],
        PUSHED
      )
    ).toEqual([{ id: "a", designFileUrl: CUSTOMER_1, designFileUrls: [CUSTOMER_1] }]);
  });

  it("leaves alone lines with no original, on another file, already reverted, or multi-sheet", () => {
    expect(
      revertPlan(
        [
          item({ id: "none", designFileUrl: PUSHED }),
          item({ id: "other", designFileUrl: "https://x/other.png", originalDesignFileUrl: CUSTOMER_1 }),
          item({ id: "back", designFileUrl: CUSTOMER_1, originalDesignFileUrl: CUSTOMER_1 }),
          item({
            id: "multi",
            designFileUrl: PUSHED,
            designFileUrls: [PUSHED, "https://x/sheet-2.png"],
            originalDesignFileUrl: CUSTOMER_2,
          }),
        ],
        PUSHED
      )
    ).toEqual([]);
    expect(revertPlan([item({ id: "back", designFileUrl: CUSTOMER_1, originalDesignFileUrl: CUSTOMER_1 })], CUSTOMER_1)).toEqual([]);
  });
});
