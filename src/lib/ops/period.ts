/**
 * Period ranges for the exec ops summary, in the business time zone
 * (America/Los_Angeles by default) so "today" matches the team's day.
 */
export type OpsPeriod = "today" | "mtd" | "last";

export const OPS_PERIODS: readonly OpsPeriod[] = ["today", "mtd", "last"];

export function parsePeriod(raw: string | null | undefined): OpsPeriod {
  return OPS_PERIODS.includes(raw as OpsPeriod) ? (raw as OpsPeriod) : "mtd";
}

/** Offset (ms) of `timeZone` from UTC at instant `at`. */
function zoneOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Wall-clock parts (y, m 1-12, d) of `at` in `timeZone`. */
function wallDate(at: Date, timeZone: string) {
  const shifted = new Date(at.getTime() + zoneOffsetMs(at, timeZone));
  return { y: shifted.getUTCFullYear(), m: shifted.getUTCMonth() + 1, d: shifted.getUTCDate() };
}

/** UTC instant of local midnight y-m-d in `timeZone`. */
function zonedMidnight(y: number, m: number, d: number, timeZone: string): Date {
  const guess = new Date(Date.UTC(y, m - 1, d));
  return new Date(guess.getTime() - zoneOffsetMs(guess, timeZone));
}

export function periodRange(
  period: OpsPeriod,
  now: Date = new Date(),
  timeZone = "America/Los_Angeles"
): { from: Date; to: Date } {
  const { y, m, d } = wallDate(now, timeZone);
  if (period === "today") {
    return { from: zonedMidnight(y, m, d, timeZone), to: now };
  }
  if (period === "mtd") {
    return { from: zonedMidnight(y, m, 1, timeZone), to: now };
  }
  const prevY = m === 1 ? y - 1 : y;
  const prevM = m === 1 ? 12 : m - 1;
  return { from: zonedMidnight(prevY, prevM, 1, timeZone), to: zonedMidnight(y, m, 1, timeZone) };
}
