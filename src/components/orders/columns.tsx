"use client";

import { ColumnDef } from "@tanstack/react-table";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { StatusBadge } from "./status-badge";
import { formatDate, getTrackingUrl } from "@/lib/utils";
import {
  INTERNAL_STATUSES,
  PRINT_STATUSES,
  PRINT_STATUS_COLORS,
} from "@/lib/constants";
import type { OrderListItem } from "@/types";
import {
  getFulfillmentGroups,
  isCustomerUploadFile,
  isTransferItemType,
} from "@/lib/orders/groups";
import {
  isExpressMethod,
  getGroupMethods,
  groupMethodFor,
} from "@/lib/orders/shipping";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ChevronRight, ChevronDown, Undo2, Loader2, PrinterCheck, MessageSquareText, Headset, ExternalLink, Tag, Zap, SplitSquareHorizontal, Store, Check } from "lucide-react";

const DELIVERY_METHODS = ["standard", "express", "pickup"] as const;

export function createColumns(opts: {
  onStatusChange: (orderId: string, newStatus: string) => Promise<void>;
  onPrintStatusChange?: (orderId: string, newPrintStatus: string) => Promise<void>;
  onCsToggle?: (orderId: string, csFlag: boolean) => Promise<void>;
  onDeliveryMethodChange?: (orderId: string, currentMethod: string | null, newMethod: string) => void;
  onOmsPush?: (orderId: string, fulfillmentOrderId?: string) => void;
  onBlanksPush?: (orderId: string) => void;
  blanksPushTooltip?: string;
  onPrintedApparelPush?: (orderId: string) => void;
  printedApparelPushTooltip?: string;
  onSplit?: (order: OrderListItem) => void;
  onSyncToShopify?: (shipmentId: string) => Promise<void>;
  loadingId: string | null;
  syncingId: string | null;
  shopifyStoreDomain?: string;
  t: {
    orderNumber: string;
    customer: string;
    date: string;
    total: string;
    items: string;
    orderStatus: string;
    tracking: string;
    printStatus: string;
    deliveryMethod: string;
    createLabel: string;
    comingSoon: string;
    noPrint: string;
    addToQueue: string;
    reprintAddToQueue: string;
    printLabels: Record<string, string>;
    csRemove: string;
    csFlag: string;
  };
}): ColumnDef<OrderListItem>[] {
  const { t } = opts;
  return [
    {
      id: "select",
      header: ({ table }) => (
        <Checkbox
          checked={table.getIsAllPageRowsSelected()}
          onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
          aria-label="Select all"
        />
      ),
      cell: ({ row }) => (
        <Checkbox
          checked={row.getIsSelected()}
          onCheckedChange={(value) => row.toggleSelected(!!value)}
          aria-label="Select row"
        />
      ),
      enableSorting: false,
    },
    {
      accessorKey: "shopifyOrderNumber",
      header: t.orderNumber,
      cell: ({ row }) => {
        const csFlag = row.original.csFlag;
        const note = row.original.notes;
        const id = row.original.id;
        const reshipFor = row.original.reshipForOrder;

        return (
          <div className="flex items-center gap-1.5">
            <Link
              href={`/orders/${row.original.id}`}
              className="font-medium text-primary hover:underline"
            >
              #{row.getValue("shopifyOrderNumber") || row.original.id.slice(0, 8)}
            </Link>
            {reshipFor && (
              <TooltipProvider delay={200}>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Link
                        href={`/orders/${reshipFor.id}`}
                        className="inline-flex items-center gap-0.5 rounded px-1 py-0 text-[10px] font-medium bg-blue-100 text-blue-700 hover:bg-blue-200 transition-colors"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Undo2 className="h-2.5 w-2.5" />
                        Reship
                      </Link>
                    }
                  />
                  <TooltipContent>
                    Reship for #{reshipFor.shopifyOrderNumber || reshipFor.id.slice(0, 8)}
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}
            <TooltipProvider delay={200}>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        opts.onCsToggle?.(id, !csFlag);
                      }}
                      className={`inline-flex items-center gap-0.5 rounded px-1 py-0 text-[10px] font-medium transition-colors ${
                        csFlag
                          ? "bg-amber-100 text-amber-700 hover:bg-amber-200"
                          : "text-muted-foreground/40 hover:text-muted-foreground hover:bg-muted"
                      }`}
                    >
                      <Headset className="h-2.5 w-2.5" />
                      CS
                    </button>
                  }
                />
                <TooltipContent>
                  {csFlag ? t.csRemove : t.csFlag}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            {note && (
              <TooltipProvider delay={200}>
                <Tooltip>
                  <TooltipTrigger
                    render={<MessageSquareText className="h-3.5 w-3.5 text-muted-foreground cursor-help shrink-0" />}
                  />
                  <TooltipContent side="right" className="max-w-[300px]">
                    <p className="text-xs whitespace-pre-wrap">{note}</p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}
          </div>
        );
      },
    },
    {
      accessorKey: "customerName",
      header: t.customer,
      cell: ({ row }) => (
        <div className="max-w-[150px] truncate">
          {row.getValue("customerName") || "-"}
        </div>
      ),
    },
    {
      accessorKey: "shopifyCreatedAt",
      header: t.date,
      cell: ({ row }) => (
        <span className="text-muted-foreground text-sm">
          {formatDate(row.getValue("shopifyCreatedAt"))}
        </span>
      ),
    },
    {
      accessorKey: "totalPrice",
      header: t.total,
      cell: ({ row }) => {
        const price = row.getValue("totalPrice") as string | null;
        return (
          <span className="text-sm">
            {price ? `$${parseFloat(price).toFixed(2)}` : "-"}
          </span>
        );
      },
    },
    {
      id: "items",
      header: t.items,
      cell: ({ row }) => {
        const items = row.original.orderItems;
        const hasTransfer = items.some((item) => isTransferItemType(item.itemType));
        // Ready Print sheets are transfers too (same group / split rules);
        // the extra badge only tells the operator a pre-made sheet is inside.
        const hasReadyPrint = items.some((item) => item.itemType === "ready_print");
        // Upload Your Gang Sheet whose print file is still the customer's
        // raw upload — someone must check it before printing.
        const hasCustomerUpload = items.some(
          (item) =>
            item.itemType === "gangsheet" && isCustomerUploadFile(item.designFileUrl)
        );
        const hasBlanks = items.some((item) => item.itemType === "other");
        const hasPrintedApparel = items.some((item) => item.itemType === "printed_apparel");
        const hasFreeSample = items.some((item) => item.itemType === "free_sample");
        const categoryCount = [hasTransfer, hasBlanks, hasPrintedApparel, hasFreeSample].filter(
          Boolean
        ).length;
        // Orders spanning more than one product type may need a split fulfillment.
        const isMixed = categoryCount >= 2;
        const isSplit = items.some((item) => item.shopifyFulfillmentOrderId);
        const canSplit = isMixed && !!row.original.shopifyOrderId;
        return (
          <div className="flex items-center gap-1 flex-wrap">
            {hasTransfer && (
              <span className="inline-flex items-center rounded px-1 py-0 text-[10px] font-medium bg-blue-100 text-blue-700">
                Transfer
              </span>
            )}
            {hasReadyPrint && (
              <span className="inline-flex items-center rounded px-1 py-0 text-[10px] font-medium bg-cyan-100 text-cyan-700">
                Ready Print
              </span>
            )}
            {hasCustomerUpload && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="inline-flex items-center rounded px-1 py-0 text-[10px] font-semibold bg-amber-100 text-amber-800 ring-1 ring-amber-400">
                      Customer Upload
                    </span>
                  }
                />
                <TooltipContent>
                  Customer-uploaded gang sheet — check the file before printing
                  (replace it with a checked print file to clear this marker)
                </TooltipContent>
              </Tooltip>
            )}
            {hasBlanks &&
              (opts.onBlanksPush ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          opts.onBlanksPush!(row.original.id);
                        }}
                        className="inline-flex items-center rounded px-1 py-0 text-[10px] font-medium bg-purple-100 text-purple-700 ring-1 ring-purple-300 hover:bg-purple-200 cursor-pointer"
                      >
                        Blanks
                      </button>
                    }
                  />
                  <TooltipContent>{opts.blanksPushTooltip ?? "Push blanks to the supplier factory"}</TooltipContent>
                </Tooltip>
              ) : (
                <span className="inline-flex items-center rounded px-1 py-0 text-[10px] font-medium bg-purple-100 text-purple-700">
                  Blanks
                </span>
              ))}
            {hasPrintedApparel &&
              (opts.onPrintedApparelPush ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          opts.onPrintedApparelPush!(row.original.id);
                        }}
                        className="inline-flex items-center rounded px-1 py-0 text-[10px] font-medium bg-rose-100 text-rose-700 ring-1 ring-rose-300 hover:bg-rose-200 cursor-pointer"
                      >
                        Printed Apparel
                      </button>
                    }
                  />
                  <TooltipContent>
                    {opts.printedApparelPushTooltip ?? "Push printed apparel to the supplier factory"}
                  </TooltipContent>
                </Tooltip>
              ) : (
                <span className="inline-flex items-center rounded px-1 py-0 text-[10px] font-medium bg-rose-100 text-rose-700">
                  Printed Apparel
                </span>
              ))}
            {hasFreeSample && (
              <span className="inline-flex items-center rounded px-1 py-0 text-[10px] font-medium bg-green-100 text-green-700">
                Free Sample
              </span>
            )}
            {isMixed &&
              (isSplit ? (
                <span className="inline-flex items-center gap-0.5 rounded px-1 py-0 text-[10px] font-medium bg-amber-100 text-amber-700">
                  <SplitSquareHorizontal className="h-2.5 w-2.5" />
                  Split
                </span>
              ) : canSplit && opts.onSplit ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          opts.onSplit!(row.original);
                        }}
                        className="inline-flex items-center gap-0.5 rounded px-1 py-0 text-[10px] font-semibold bg-amber-100 text-amber-800 ring-1 ring-amber-300 hover:bg-amber-200 cursor-pointer"
                      >
                        <SplitSquareHorizontal className="h-2.5 w-2.5" />
                        Split?
                      </button>
                    }
                  />
                  <TooltipContent>
                    Multiple product types — split fulfillment to ship each separately
                  </TooltipContent>
                </Tooltip>
              ) : (
                <span className="inline-flex items-center rounded px-1 py-0 text-[10px] font-medium bg-amber-100 text-amber-700 ring-1 ring-amber-300">
                  Mixed
                </span>
              ))}
          </div>
        );
      },
    },
    {
      accessorKey: "shippingMethod",
      header: t.deliveryMethod,
      cell: ({ row }) => {
        const method = row.original.shippingMethod;
        const id = row.original.id;
        const loading = opts.loadingId === id;
        const groups = getFulfillmentGroups(row.original.orderItems);
        const groupMethods = getGroupMethods(row.original.groupShippingMethods);

        // Pickup in store: no label, no delivery-method choice — the badge
        // screams so the order gets prepared first.
        if (row.original.isPickup) {
          return (
            <Badge
              variant="outline"
              className="text-xs border-0 bg-rose-100 text-rose-700 font-semibold"
            >
              <Store className="h-3 w-3 mr-0.5" />
              Pickup{method ? ` · ${method}` : ""}
            </Badge>
          );
        }

        const renderBadge = (m: string | null) => {
          if (!m) return <span className="text-sm text-muted-foreground">-</span>;
          const isExpress = isExpressMethod(m);
          return (
            <Badge
              variant="outline"
              className={`text-xs border-0 ${
                isExpress
                  ? "bg-orange-100 text-orange-700"
                  : "bg-gray-100 text-gray-600"
              }`}
            >
              {isExpress && <Zap className="h-3 w-3 mr-0.5" />}
              {m}
            </Badge>
          );
        };

        // Split order with per-group delivery methods (e.g. blanks Standard +
        // transfers Express): show each group's own method.
        if (groups.length > 0 && groupMethods) {
          return (
            <div className="space-y-0.5">
              {groups.map((g) => (
                <div key={g.foId} className="flex items-center gap-1">
                  <span className="text-[10px] font-medium text-amber-700">
                    G{g.num}
                  </span>
                  {renderBadge(groupMethodFor(groupMethods, g.foId, method))}
                </div>
              ))}
            </div>
          );
        }

        if (!opts.onDeliveryMethodChange) return renderBadge(method);

        return (
          <Select
            value={method || ""}
            onValueChange={(v) => {
              if (v && v !== method) {
                opts.onDeliveryMethodChange!(id, method, v);
              }
            }}
            disabled={loading}
          >
            <SelectTrigger className="h-7 w-auto border-0 bg-transparent p-0 shadow-none focus:ring-0 [&>svg]:hidden">
              {loading ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                renderBadge(method)
              )}
            </SelectTrigger>
            <SelectContent>
              {DELIVERY_METHODS.map((m) => (
                <SelectItem key={m} value={m}>
                  {renderBadge(m)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        );
      },
    },
    {
      accessorKey: "internalStatus",
      header: t.orderStatus,
      cell: ({ row }) => {
        const status = row.original.internalStatus;
        const id = row.original.id;
        const loading = opts.loadingId === id;

        return (
          <Select
            value={status}
            onValueChange={(v) => {
              if (v && v !== status) {
                opts.onStatusChange(id, v);
              }
            }}
            disabled={loading}
          >
            <SelectTrigger className="h-7 w-auto border-0 bg-transparent p-0 shadow-none focus:ring-0 [&>svg]:hidden">
              {loading ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <StatusBadge status={status} />
              )}
            </SelectTrigger>
            <SelectContent>
              {INTERNAL_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  <StatusBadge status={s} />
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        );
      },
    },
    {
      id: "groupStatus",
      header: "",
      cell: ({ row }) => {
        const groups = getFulfillmentGroups(row.original.orderItems);
        if (groups.length === 0) return null;
        return (
          <div className="space-y-0.5">
            {groups.map((g) => {
              const sh = (row.original.shipments ?? []).find(
                (x) => x.shopifyFulfillmentOrderId === g.foId && x.trackingNumber
              );
              const state = !sh
                ? { text: "No label", cls: "bg-gray-100 text-gray-500" }
                : sh.status === "shipped" || sh.syncStatus === "SYNCED"
                  ? { text: "Shipped", cls: "bg-green-100 text-green-700" }
                  : { text: "Label", cls: "bg-blue-100 text-blue-700" };
              return (
                <div key={g.foId} className="flex items-center gap-1 whitespace-nowrap">
                  <span className="text-[10px] text-muted-foreground">
                    G{g.num}·{g.label}
                  </span>
                  <span className={`text-[10px] px-1 py-0 rounded ${state.cls}`}>{state.text}</span>
                </div>
              );
            })}
          </div>
        );
      },
    },
    {
      id: "tracking",
      header: t.tracking,
      cell: ({ row }) => {
        const groups = getFulfillmentGroups(row.original.orderItems);
        const allShipments = row.original.shipments ?? [];

        // Tracking block (carrier, number, status, sync) for a single shipment.
        const renderShipment = (sh: (typeof allShipments)[number]) => {
          const carrier = sh.carrier;
          const tn = sh.trackingNumber;
          const trackingUrl =
            sh.trackingUrl || (tn ? getTrackingUrl(carrier, tn) : null);
          const transitStatus = sh.status;
          const isOms = sh.providerName === "eccangtms";
          const syncStatus = sh.syncStatus || "NOT_SYNCED";
          const syncing = opts.syncingId === sh.id;
          return (
            <div className="space-y-0.5">
              {carrier && (
                <span className="text-xs font-medium text-muted-foreground block">
                  {carrier}
                </span>
              )}
              {!tn ? (
                <span className="text-xs text-muted-foreground block">
                  Label created · tracking pending
                </span>
              ) : trackingUrl ? (
                <a
                  href={trackingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-mono text-primary hover:underline block max-w-[140px] truncate"
                >
                  {tn}
                </a>
              ) : (
                <span className="text-xs font-mono block max-w-[140px] truncate">{tn}</span>
              )}
              <div className="flex items-center gap-1 flex-wrap">
                {transitStatus && <StatusBadge status={transitStatus} />}
                {isOms && syncStatus === "SYNCED" && (
                  <Badge variant="outline" className="text-[10px] bg-green-50 text-green-700 border-0 gap-0.5 px-1.5 py-0">
                    Synced
                  </Badge>
                )}
                {isOms && syncStatus === "FAILED" && (
                  <Button
                    size="xs"
                    variant="outline"
                    className="text-[10px] h-5 text-red-600 border-red-200 hover:bg-red-50"
                    disabled={syncing}
                    onClick={() => opts.onSyncToShopify?.(sh.id)}
                  >
                    {syncing ? <Loader2 className="h-3 w-3 animate-spin" /> : "Retry Sync"}
                  </Button>
                )}
                {isOms && syncStatus === "NOT_SYNCED" && (
                  <Button
                    size="xs"
                    variant="outline"
                    className="text-[10px] h-5"
                    disabled={syncing}
                    onClick={() => opts.onSyncToShopify?.(sh.id)}
                  >
                    {syncing ? <Loader2 className="h-3 w-3 animate-spin" /> : "Sync to Shopify"}
                  </Button>
                )}
              </div>
            </div>
          );
        };

        // Split order: show one tracking block per fulfillment group.
        if (groups.length > 0) {
          const shopifyOrderId = row.original.shopifyOrderId;
          const domain = opts.shopifyStoreDomain;
          return (
            <div className="space-y-1.5">
              {groups.map((g) => {
                const sh =
                  allShipments.find((s) => s.shopifyFulfillmentOrderId === g.foId) || null;
                return (
                  <div key={g.foId} className="border-l-2 border-amber-200 pl-1.5">
                    <span className="text-[10px] font-medium text-amber-700 block">
                      G{g.num} · {g.label}
                    </span>
                    {sh ? (
                      renderShipment(sh)
                    ) : (
                      <Popover>
                        <PopoverTrigger
                          render={
                            <Button
                              size="xs"
                              variant="outline"
                              className="gap-1 text-xs mt-0.5"
                            >
                              <Tag className="h-3 w-3" />
                              {t.createLabel}
                              <ChevronDown className="h-3 w-3" />
                            </Button>
                          }
                        />
                        <PopoverContent className="w-44 p-1" align="start">
                          <button
                            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent transition-colors"
                            onClick={() => {
                              if (domain && shopifyOrderId) {
                                window.open(
                                  `https://${domain}/admin/orders/${shopifyOrderId}`,
                                  "_blank"
                                );
                              }
                            }}
                            disabled={!domain || !shopifyOrderId}
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            Shopify
                          </button>
                          <button
                            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent transition-colors"
                            onClick={() => opts.onOmsPush?.(row.original.id, g.foId)}
                            disabled={!opts.onOmsPush}
                          >
                            <Tag className="h-3.5 w-3.5" />
                            OMS
                          </button>
                        </PopoverContent>
                      </Popover>
                    )}
                  </div>
                );
              })}
            </div>
          );
        }

        const tracking = row.original.trackingNumber;
        const shipment = row.original.shipments?.[0];
        const carrier = shipment?.carrier || row.original.carrier;
        const trackingUrl =
          shipment?.trackingUrl ||
          (tracking ? getTrackingUrl(carrier ?? null, tracking) : null);
        const transitStatus = shipment?.status;

        // Pickup in store: no label — the action is marking it ready for
        // pickup (notifies the customer via Shopify).
        if (row.original.isPickup && !tracking) {
          const status = row.original.internalStatus;
          if (status === "PICKED_UP") {
            return <StatusBadge status={status} />;
          }
          const loading = opts.loadingId === row.original.id;
          // Linear pickup flow, one action per state: mark ready (notifies
          // the customer) → mark picked up (fulfills in Shopify).
          const awaiting = status === "READY_FOR_PICKUP";
          return (
            <Button
              size="xs"
              className={`gap-1 text-xs text-white ${
                awaiting
                  ? "bg-teal-600 hover:bg-teal-700"
                  : "bg-rose-600 hover:bg-rose-700"
              }`}
              disabled={loading}
              onClick={() =>
                opts.onStatusChange(
                  row.original.id,
                  awaiting ? "PICKED_UP" : "READY_FOR_PICKUP"
                )
              }
            >
              {loading ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : awaiting ? (
                <Check className="h-3 w-3" />
              ) : (
                <Store className="h-3 w-3" />
              )}
              {awaiting ? "Mark as Picked Up" : "Ready for Pickup"}
            </Button>
          );
        }

        if (!tracking) {
          const shopifyOrderId = row.original.shopifyOrderId;
          const domain = opts.shopifyStoreDomain;

          return (
            <Popover>
              <PopoverTrigger
                render={
                  <Button variant="outline" size="xs" className="gap-1 text-xs">
                    <Tag className="h-3 w-3" />
                    {t.createLabel}
                    <ChevronDown className="h-3 w-3" />
                  </Button>
                }
              />
              <PopoverContent className="w-44 p-1" align="start">
                <button
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent transition-colors"
                  onClick={() => {
                    if (domain && shopifyOrderId) {
                      window.open(
                        `https://${domain}/admin/orders/${shopifyOrderId}`,
                        "_blank"
                      );
                    }
                  }}
                  disabled={!domain || !shopifyOrderId}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Shopify
                </button>
                <button
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent transition-colors"
                  onClick={() => opts.onOmsPush?.(row.original.id)}
                  disabled={!opts.onOmsPush}
                >
                  <Tag className="h-3.5 w-3.5" />
                  OMS
                </button>
              </PopoverContent>
            </Popover>
          );
        }

        const isOms = shipment?.providerName === "eccangtms";
        const syncStatus = shipment?.syncStatus || "NOT_SYNCED";
        const syncing = opts.syncingId === shipment?.id;

        return (
          <div className="space-y-0.5">
            {carrier && (
              <span className="text-xs font-medium text-muted-foreground block">
                {carrier}
              </span>
            )}
            {trackingUrl ? (
              <a
                href={trackingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-mono text-primary hover:underline block max-w-[140px] truncate"
              >
                {tracking}
              </a>
            ) : (
              <span className="text-xs font-mono block max-w-[140px] truncate">
                {tracking}
              </span>
            )}
            <div className="flex items-center gap-1">
              {transitStatus && <StatusBadge status={transitStatus} />}
              {isOms && syncStatus === "SYNCED" && (
                <Badge variant="outline" className="text-[10px] bg-green-50 text-green-700 border-0 gap-0.5 px-1.5 py-0">
                  Synced
                </Badge>
              )}
              {isOms && syncStatus === "FAILED" && (
                <Button
                  size="xs"
                  variant="outline"
                  className="text-[10px] h-5 text-red-600 border-red-200 hover:bg-red-50"
                  disabled={syncing}
                  onClick={() => shipment && opts.onSyncToShopify?.(shipment.id)}
                >
                  {syncing ? <Loader2 className="h-3 w-3 animate-spin" /> : "Retry Sync"}
                </Button>
              )}
              {isOms && syncStatus === "NOT_SYNCED" && (
                <Button
                  size="xs"
                  variant="outline"
                  className="text-[10px] h-5"
                  disabled={syncing}
                  onClick={() => shipment && opts.onSyncToShopify?.(shipment.id)}
                >
                  {syncing ? <Loader2 className="h-3 w-3 animate-spin" /> : "Sync to Shopify"}
                </Button>
              )}
            </div>
          </div>
        );
      },
    },
    {
      accessorKey: "printStatus",
      header: t.printStatus,
      cell: ({ row }) => {
        const printStatus = row.original.printStatus;
        const id = row.original.id;
        const loading = opts.loadingId === id;
        const cancelled = row.original.internalStatus === "CANCELLED";
        const extraFiles = Array.isArray(row.original.extraPrintFiles) ? row.original.extraPrintFiles as unknown[] : [];
        const hasPrintFiles = row.original.orderItems.some(
          (item) => item.designFileUrl
        ) || extraFiles.length > 0;
        const canQueue = hasPrintFiles && (printStatus === "NONE" || printStatus === "READY");

        const renderBadge = (s: string) => {
          if (s === "NONE") return <span className="text-muted-foreground text-sm">-</span>;
          const colors = cancelled
            ? { bg: "bg-gray-100", text: "text-gray-400" }
            : PRINT_STATUS_COLORS[s] || { bg: "bg-gray-100", text: "text-gray-500" };
          return (
            <Badge variant="outline" className={`${colors.bg} ${colors.text} border-0 text-xs`}>
              {t.printLabels[s] || s}
            </Badge>
          );
        };

        const statusSelect = opts.onPrintStatusChange ? (
          <Select
            value={printStatus}
            onValueChange={(v) => {
              if (v && v !== printStatus) {
                opts.onPrintStatusChange!(id, v);
              }
            }}
            disabled={loading || cancelled}
          >
            <SelectTrigger className="h-7 w-auto border-0 bg-transparent p-0 shadow-none focus:ring-0 disabled:opacity-100 [&>svg]:hidden">
              {loading ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                renderBadge(printStatus)
              )}
            </SelectTrigger>
            <SelectContent>
              {PRINT_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {renderBadge(s)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          renderBadge(printStatus)
        );

        return (
          <div className="flex items-center gap-1">
            {statusSelect}
            {!hasPrintFiles && (
              <Badge
                variant="outline"
                className="text-xs text-muted-foreground border-dashed gap-1"
              >
                <PrinterCheck className="h-3 w-3" />
                {t.noPrint}
              </Badge>
            )}
            {canQueue && opts.onPrintStatusChange && (
              <Button
                size="xs"
                variant="outline"
                disabled={loading || cancelled}
                onClick={() => opts.onPrintStatusChange!(id, "IN_QUEUE")}
              >
                {loading ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <>
                    {t.addToQueue}
                    <ChevronRight className="h-3 w-3" />
                  </>
                )}
              </Button>
            )}
            {printStatus === "DONE" && opts.onPrintStatusChange && (
              <Button
                size="xs"
                variant="outline"
                disabled={loading || cancelled}
                onClick={() => opts.onPrintStatusChange!(id, "IN_QUEUE")}
              >
                {loading ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <>
                    {t.reprintAddToQueue}
                    <Undo2 className="h-3 w-3" />
                  </>
                )}
              </Button>
            )}
          </div>
        );
      },
    },
  ];
}
