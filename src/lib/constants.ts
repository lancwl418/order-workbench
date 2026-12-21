export const INTERNAL_STATUSES = [
  "OPEN",
  "REVIEW",
  "LABEL_CREATED",
  "SHIPPED",
  "DELIVERED",
  "DELAYED",
  "CANCELLED",
  "DISMISSED",
  "PICKED_UP",
  "READY_FOR_PICKUP",
] as const;

export const PRINT_STATUSES = [
  "NONE",
  "READY",
  "IN_QUEUE",
  "GROUPED",
  "DONE",
] as const;

export const SHIPPING_ROUTES = [
  "NOT_ASSIGNED",
  "THIRD_PARTY",
  "SHOPIFY",
] as const;

export const LABEL_STATUSES = [
  "NOT_CREATED",
  "PENDING",
  "CREATED",
  "SYNCED_TO_SHOPIFY",
  "SYNC_FAILED",
] as const;

export const PRINT_STATUS_LABELS: Record<string, string> = {
  NONE: "No File",
  READY: "Ready",
  IN_QUEUE: "In Queue",
  GROUPED: "Grouped",
  DONE: "Done",
};

export const PRINT_STATUS_COLORS: Record<string, { bg: string; text: string }> = {
  NONE: { bg: "bg-gray-100", text: "text-gray-500" },
  READY: { bg: "bg-yellow-100", text: "text-yellow-700" },
  IN_QUEUE: { bg: "bg-purple-100", text: "text-purple-700" },
  GROUPED: { bg: "bg-indigo-100", text: "text-indigo-700" },
  DONE: { bg: "bg-emerald-100", text: "text-emerald-700" },
};

export const STATUS_LABELS: Record<string, string> = {
  OPEN: "Open",
  REVIEW: "Review",
  LABEL_CREATED: "Label Created",
  SHIPPED: "Shipped",
  DELIVERED: "Delivered",
  DELAYED: "Delayed",
  CANCELLED: "Cancelled",
  DISMISSED: "Dismissed",
  PICKED_UP: "Picked Up",
  READY_FOR_PICKUP: "Ready for Pickup",
  NOT_ASSIGNED: "Not Assigned",
  THIRD_PARTY: "Third Party",
  SHOPIFY: "Shopify",
  NOT_CREATED: "Not Created",
  PENDING: "Pending",
  CREATED: "Created",
  SYNCED_TO_SHOPIFY: "Synced",
  SYNC_FAILED: "Sync Failed",
  // EccangTMS OMS statuses
  no_tracking: "No Tracking",
  label_created: "Label Created",
  collected: "Collected",
  long_transit: "Transit Too Long",
  exception: "Exception",
  returned: "Returned",
  delivery_failed: "Delivery Failed",
  // Shopify shipment transit statuses
  label_purchased: "Label Purchased",
  label_printed: "Label Printed",
  confirmed: "Confirmed",
  in_transit: "In Transit",
  out_for_delivery: "Out for Delivery",
  attempted_delivery: "Attempted Delivery",
  ready_for_pickup: "Ready for Pickup",
  delivered: "Delivered",
  failure: "Delivery Failed",
  success: "Fulfilled",
  pending: "Pending",
  shipped: "Shipped",
};

export const STATUS_COLORS: Record<string, { bg: string; text: string }> = {
  // Internal order statuses
  OPEN: { bg: "bg-yellow-100", text: "text-yellow-700" },
  REVIEW: { bg: "bg-amber-100", text: "text-amber-700" },         // same as CS flag
  LABEL_CREATED: { bg: "bg-blue-100", text: "text-blue-700" },    // same as confirmed
  SHIPPED: { bg: "bg-sky-100", text: "text-sky-700" },            // same as in_transit
  DELIVERED: { bg: "bg-emerald-100", text: "text-emerald-700" },  // same as delivered
  DELAYED: { bg: "bg-red-100", text: "text-red-700" },
  CANCELLED: { bg: "bg-gray-100", text: "text-gray-400" },        // faded
  DISMISSED: { bg: "bg-gray-100", text: "text-gray-400" },        // faded
  PICKED_UP: { bg: "bg-teal-100", text: "text-teal-700" },
  READY_FOR_PICKUP: { bg: "bg-fuchsia-100", text: "text-fuchsia-700" },
  // Shipping route
  NOT_ASSIGNED: { bg: "bg-gray-100", text: "text-gray-500" },
  THIRD_PARTY: { bg: "bg-orange-100", text: "text-orange-700" },
  SHOPIFY: { bg: "bg-green-100", text: "text-green-700" },
  // Label statuses
  NOT_CREATED: { bg: "bg-gray-100", text: "text-gray-500" },
  PENDING: { bg: "bg-blue-100", text: "text-blue-700" },
  CREATED: { bg: "bg-blue-100", text: "text-blue-700" },          // same as confirmed
  SYNCED_TO_SHOPIFY: { bg: "bg-emerald-100", text: "text-emerald-700" },
  SYNC_FAILED: { bg: "bg-red-100", text: "text-red-700" },
  // EccangTMS OMS statuses
  no_tracking: { bg: "bg-gray-100", text: "text-gray-500" },
  label_created: { bg: "bg-blue-100", text: "text-blue-700" },    // same as confirmed
  collected: { bg: "bg-sky-100", text: "text-sky-700" },           // same as in_transit
  long_transit: { bg: "bg-amber-100", text: "text-amber-700" },
  exception: { bg: "bg-orange-100", text: "text-orange-700" },
  returned: { bg: "bg-purple-100", text: "text-purple-700" },
  delivery_failed: { bg: "bg-red-100", text: "text-red-700" },
  // Shopify shipment transit statuses
  label_purchased: { bg: "bg-gray-100", text: "text-gray-600" },
  label_printed: { bg: "bg-gray-100", text: "text-gray-600" },
  confirmed: { bg: "bg-blue-100", text: "text-blue-700" },
  in_transit: { bg: "bg-sky-100", text: "text-sky-700" },
  out_for_delivery: { bg: "bg-orange-100", text: "text-orange-700" },
  attempted_delivery: { bg: "bg-amber-100", text: "text-amber-700" },
  ready_for_pickup: { bg: "bg-teal-100", text: "text-teal-700" },
  delivered: { bg: "bg-emerald-100", text: "text-emerald-700" },   // same as DELIVERED
  failure: { bg: "bg-red-100", text: "text-red-700" },
  success: { bg: "bg-emerald-100", text: "text-emerald-700" },
  pending: { bg: "bg-slate-100", text: "text-slate-600" },
  shipped: { bg: "bg-sky-100", text: "text-sky-700" },            // same as in_transit
};

export const DELAY_COLORS = {
  RED: { bg: "bg-red-50", border: "border-red-200", text: "text-red-700" },
  YELLOW: { bg: "bg-yellow-50", border: "border-yellow-200", text: "text-yellow-700" },
  BLUE: { bg: "bg-blue-50", border: "border-blue-200", text: "text-blue-700" },
  GREY: { bg: "bg-gray-50", border: "border-gray-200", text: "text-gray-500" },
};

export const CS_ISSUE_TYPES = [
  "background",
  "image_quality",
  "size_issue",
  "shipping_issue",
  "design_edit",
  "complaint",
  "out_of_stock",
  "refund_request",
  "quality_defect",
  "others",
] as const;

export const CS_ISSUE_TYPE_LABELS: Record<string, string> = {
  background: "Background",
  image_quality: "Image Quality",
  size_issue: "Size Issue",
  shipping_issue: "Shipping Issue",
  design_edit: "Design Edit",
  complaint: "Complaint",
  out_of_stock: "Out of Stock",
  refund_request: "Refund Request",
  quality_defect: "Product Quality Defect",
  others: "Others",
};

export const SLA_BUSINESS_DAYS = parseInt(process.env.SLA_BUSINESS_DAYS || "3", 10);

// ─── Exception Management ─────────────────────────────────────

export const EXCEPTION_TYPE_LABELS: Record<string, string> = {
  NO_MOVEMENT_AFTER_LABEL: "No Movement",
  LONG_TRANSIT: "Long Transit",
  DELIVERY_FAILURE: "Delivery Failed",
  PRODUCTION_DELAY: "Production Delay",
};

export const EXCEPTION_STATUS_LABELS: Record<string, string> = {
  OPEN: "Open",
  INVESTIGATING: "Investigating",
  RESOLVED: "Resolved",
  AUTO_RESOLVED: "Auto-Resolved",
};

export const EXCEPTION_SEVERITY_LABELS: Record<string, string> = {
  HIGH: "High",
  MEDIUM: "Medium",
  LOW: "Low",
};

export const EXCEPTION_TYPE_COLORS: Record<string, { bg: string; text: string }> = {
  NO_MOVEMENT_AFTER_LABEL: { bg: "bg-orange-100", text: "text-orange-700" },
  LONG_TRANSIT: { bg: "bg-amber-100", text: "text-amber-700" },
  DELIVERY_FAILURE: { bg: "bg-red-100", text: "text-red-700" },
  PRODUCTION_DELAY: { bg: "bg-purple-100", text: "text-purple-700" },
};

export const EXCEPTION_STATUS_COLORS: Record<string, { bg: string; text: string }> = {
  OPEN: { bg: "bg-red-100", text: "text-red-700" },
  INVESTIGATING: { bg: "bg-blue-100", text: "text-blue-700" },
  RESOLVED: { bg: "bg-green-100", text: "text-green-700" },
  AUTO_RESOLVED: { bg: "bg-emerald-100", text: "text-emerald-700" },
};

export const EXCEPTION_SEVERITY_COLORS: Record<string, { bg: string; text: string }> = {
  HIGH: { bg: "bg-red-100", text: "text-red-700" },
  MEDIUM: { bg: "bg-amber-100", text: "text-amber-700" },
  LOW: { bg: "bg-slate-100", text: "text-slate-600" },
};

export const EXCEPTION_THRESHOLDS = {
  NO_MOVEMENT_DAYS: 2,
  LONG_TRANSIT_BUSINESS_DAYS: 7,
  PRODUCTION_DELAY_DAYS: 2,
} as const;

export const DELIVERY_FAILURE_STATUSES = [
  "failure",
  "attempted_delivery",
] as const;

export const PRODUCTION_COMPLETE_STATUSES = [
  "LABEL_CREATED",
  "SHIPPED",
  "CANCELLED",
  "PICKED_UP",
  "READY_FOR_PICKUP",
] as const;

/**
 * Status workflow: defines the linear progression of order statuses.
 * DELAYED is a side-state (not in the main flow).
 */
const STATUS_FLOW = [
  "OPEN",
  "REVIEW",
  "LABEL_CREATED",
  "SHIPPED",
  "DELIVERED",
] as const;

export function getNextStatus(current: string): string | null {
  const idx = STATUS_FLOW.indexOf(current as (typeof STATUS_FLOW)[number]);
  if (idx === -1 || idx >= STATUS_FLOW.length - 1) return null;
  return STATUS_FLOW[idx + 1];
}

export function getPrevStatus(current: string): string | null {
  const idx = STATUS_FLOW.indexOf(current as (typeof STATUS_FLOW)[number]);
  if (idx <= 0) return null;
  return STATUS_FLOW[idx - 1];
}

/** Statuses where CS issues are still being reviewed */
export const CS_REVIEW_STATUSES = ["OPEN", "REVIEW"] as const;

/** Whether csFlag should be auto-cleared for the given status (beyond CS review phase) */
export function shouldAutoClearCsFlag(
  newStatus: string,
  existingCsFlag: boolean
): boolean {
  return existingCsFlag && !CS_REVIEW_STATUSES.includes(newStatus as typeof CS_REVIEW_STATUSES[number]);
}
