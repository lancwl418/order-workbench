import { describe, expect, it } from "vitest";
import { parsePeriod, periodRange } from "@/lib/ops/period";
import { csHealth, supplyHealth, type HealthInput } from "@/lib/ops/health";

const calm: HealthInput = {
  unshippedOverdue: 0,
  openExceptionsHigh: 0,
  factoryRejectedOpen: 0,
  csQueueOpen: 0,
  csTicketsOpen: 0,
  csOldestTicketHours: null,
};

describe("parsePeriod", () => {
  it("defaults unknown values to mtd", () => {
    expect(parsePeriod(null)).toBe("mtd");
    expect(parsePeriod("year")).toBe("mtd");
    expect(parsePeriod("today")).toBe("today");
    expect(parsePeriod("last")).toBe("last");
  });
});

describe("periodRange (America/Los_Angeles)", () => {
  // 2026-12-21 05:00 UTC = 2026-12-20 21:00 PST
  const now = new Date("2026-12-21T05:00:00Z");

  it("today starts at local midnight", () => {
    const { from, to } = periodRange("today", now);
    expect(from.toISOString()).toBe("2026-12-20T08:00:00.000Z");
    expect(to).toBe(now);
  });

  it("mtd starts on the 1st, local time", () => {
    expect(periodRange("mtd", now).from.toISOString()).toBe("2026-12-01T08:00:00.000Z");
  });

  it("last is the full previous month and handles DST", () => {
    const { from, to } = periodRange("last", now);
    // Nov 1 2026 00:00 PDT (UTC-7) → Dec 1 00:00 PST (UTC-8)
    expect(from.toISOString()).toBe("2026-11-01T07:00:00.000Z");
    expect(to.toISOString()).toBe("2026-12-01T08:00:00.000Z");
  });

  it("last wraps the year in January", () => {
    const jan = new Date("2027-01-10T20:00:00Z");
    expect(periodRange("last", jan).from.toISOString()).toBe("2026-12-01T08:00:00.000Z");
  });
});

describe("health", () => {
  it("is ok when nothing is waiting", () => {
    expect(supplyHealth(calm)).toBe("ok");
    expect(csHealth(calm)).toBe("ok");
  });

  it("supply goes warn then bad as overdue orders grow", () => {
    expect(supplyHealth({ ...calm, unshippedOverdue: 2 })).toBe("warn");
    expect(supplyHealth({ ...calm, unshippedOverdue: 10 })).toBe("bad");
    expect(supplyHealth({ ...calm, openExceptionsHigh: 5 })).toBe("bad");
    expect(supplyHealth({ ...calm, factoryRejectedOpen: 1 })).toBe("warn");
  });

  it("cs goes bad when a ticket waits 3 days", () => {
    expect(csHealth({ ...calm, csTicketsOpen: 1, csOldestTicketHours: 2 })).toBe("warn");
    expect(csHealth({ ...calm, csTicketsOpen: 1, csOldestTicketHours: 72 })).toBe("bad");
  });
});
