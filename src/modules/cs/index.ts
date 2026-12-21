/**
 * Customer-service module. Everything CS-related that leaves the workbench
 * (Lark today, a standalone CS system later) goes through here, so the rest
 * of the app only calls recordCsEvent and never talks to Lark directly.
 */
export { recordCsEvent, CS_EVENT_TYPES } from "./events";
export type { CsEventType, CsEventData, CsEventPayload, OrderSnapshot } from "./events";
export { dispatchPendingCsEvents } from "./dispatch";
export { maybeRecordDailyDigest } from "./digest";
export { renderCsEvent } from "./lark-cards";
export { loadCsOwnership } from "./ownership";
export { orderIdsForOwner, UNASSIGNED_OWNER } from "./owners";
export type { OwnerGroup, OrderRef } from "./owners";
