/**
 * Traffic-light health for the exec dashboard and the ops map, derived from
 * the ops summary. Thresholds live here so exec and the map agree.
 */
export type Health = "ok" | "warn" | "bad";

export interface HealthInput {
  unshippedOverdue: number; // open orders older than OVERDUE_DAYS, not shipped
  openExceptionsHigh: number; // open HIGH-severity logistics exceptions
  factoryRejectedOpen: number; // factory send-backs not resolved
  csQueueOpen: number;
  csTicketsOpen: number;
  csOldestTicketHours: number | null;
}

export const THRESHOLDS = {
  supply: { warnOverdue: 1, badOverdue: 10, badHighExceptions: 5, warnRejected: 1 },
  cs: { warnTicketHours: 24, badTicketHours: 72, badQueue: 30 },
} as const;

const worst = (...hs: Health[]): Health =>
  hs.includes("bad") ? "bad" : hs.includes("warn") ? "warn" : "ok";

export function supplyHealth(i: HealthInput): Health {
  const t = THRESHOLDS.supply;
  const overdue: Health =
    i.unshippedOverdue >= t.badOverdue ? "bad" : i.unshippedOverdue >= t.warnOverdue ? "warn" : "ok";
  const exceptions: Health =
    i.openExceptionsHigh >= t.badHighExceptions ? "bad" : i.openExceptionsHigh > 0 ? "warn" : "ok";
  const rejected: Health = i.factoryRejectedOpen >= t.warnRejected ? "warn" : "ok";
  return worst(overdue, exceptions, rejected);
}

export function csHealth(i: HealthInput): Health {
  const t = THRESHOLDS.cs;
  const age = i.csOldestTicketHours ?? 0;
  const ticket: Health = age >= t.badTicketHours ? "bad" : age >= t.warnTicketHours ? "warn" : "ok";
  const queue: Health = i.csQueueOpen >= t.badQueue ? "bad" : i.csQueueOpen > 0 || i.csTicketsOpen > 0 ? "warn" : "ok";
  return worst(ticket, queue);
}
