"use client";

import { useMemo, useState, useCallback, useRef, useEffect } from "react";
import { ColumnDef } from "@tanstack/react-table";
import useSWR from "swr";
import { useTranslations } from "next-intl";
import { useOrders } from "@/hooks/use-orders";
import { useIsMobile } from "@/hooks/use-mobile";
import { DataTable } from "@/components/orders/data-table";
import { StatusBadge } from "@/components/orders/status-badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { toast } from "sonner";
import { formatDate, timeAgo } from "@/lib/utils";
import { CS_ISSUE_TYPES } from "@/lib/constants";
import type { OrderListItem } from "@/types";
import type { CsCommentWithUser } from "@/types";
import Link from "next/link";
import {
  Flag,
  Loader2,
  MessageSquare,
  Paperclip,
  Send,
  FileText,
  Image as ImageIcon,
  X,
} from "lucide-react";
import { MentionInput } from "@/components/cs/mention-input";
import { PrioritySelector } from "@/components/cs/priority-stars";
import { DesignerTickets } from "@/components/cs/designer-tickets";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function CSQueuePage() {
  const isMobile = useIsMobile();
  const tCS = useTranslations("csQueue");
  const tIssue = useTranslations("csIssueType");
  const tCommon = useTranslations("common");

  const {
    orders,
    pagination,
    isLoading,
    setPage,
    setSort,
    setCsOwner,
    filters,
    refresh,
  } = useOrders("cs-queue");

  // Per-person view (?owner=<username> or ?owner=unassigned), the same split
  // as the morning Lark summary. Read from the URL on load so the summary's
  // links open straight onto that person's items.
  useEffect(() => {
    const owner = new URLSearchParams(window.location.search).get("owner");
    if (owner) setCsOwner(owner);
  }, [setCsOwner]);

  const selectOwner = useCallback(
    (owner: string | undefined) => {
      setCsOwner(owner);
      const url = new URL(window.location.href);
      if (owner) url.searchParams.set("owner", owner);
      else url.searchParams.delete("owner");
      window.history.replaceState(null, "", url.toString());
    },
    [setCsOwner]
  );

  const { data: owners, mutate: refreshOwners } = useSWR<{
    people: { username: string; name: string; count: number }[];
    unassigned: number;
    items?: Record<string, { raisedBy: string | null; with: string[] }>;
  }>("/api/cs-queue/owners", fetcher);
  const ownerItems = owners?.items;

  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [sheetOrder, setSheetOrder] = useState<OrderListItem | null>(null);

  const handleResolve = useCallback(
    async (orderId: string) => {
      setResolvingId(orderId);
      try {
        const res = await fetch(`/api/orders/${orderId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ csFlag: false }),
        });
        if (!res.ok) throw new Error("Failed to resolve");
        toast.success("CS flag removed");
        refresh();
        refreshOwners();
      } catch {
        toast.error("Failed to resolve CS issue");
      } finally {
        setResolvingId(null);
      }
    },
    [refresh, refreshOwners]
  );

  const handleIssueTypeChange = useCallback(
    async (orderId: string, csIssueType: string) => {
      try {
        const res = await fetch(`/api/orders/${orderId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ csIssueType }),
        });
        if (!res.ok) throw new Error("Failed");
        toast.success("Issue type updated");
        refresh();
      } catch {
        toast.error("Failed to update issue type");
      }
    },
    [refresh]
  );

  const handlePriorityChange = useCallback(
    async (orderId: string, csPriority: number) => {
      try {
        const res = await fetch(`/api/orders/${orderId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ csPriority }),
        });
        if (!res.ok) throw new Error("Failed");
        refresh();
      } catch {
        toast.error("Failed to update priority");
      }
    },
    [refresh]
  );

  const columns: ColumnDef<OrderListItem>[] = useMemo(
    () => [
      {
        accessorKey: "csPriority",
        header: tCS("columns.priority"),
        cell: ({ row }) => (
          <PrioritySelector
            value={row.original.csPriority || 0}
            onChange={(v) => handlePriorityChange(row.original.id, v)}
          />
        ),
      },
      {
        accessorKey: "shopifyOrderNumber",
        header: tCS("columns.orderNumber"),
        cell: ({ row }) => (
          <Link
            href={`/orders/${row.original.id}`}
            className="font-medium text-primary hover:underline"
          >
            #{row.getValue("shopifyOrderNumber") || row.original.id.slice(0, 8)}
          </Link>
        ),
      },
      {
        accessorKey: "customerName",
        header: tCS("columns.customer"),
        cell: ({ row }) => (
          <div className="max-w-[150px] truncate">
            {row.getValue("customerName") || "-"}
          </div>
        ),
      },
      {
        accessorKey: "internalStatus",
        header: tCS("columns.status"),
        cell: ({ row }) => (
          <StatusBadge status={row.getValue("internalStatus")} />
        ),
      },
      {
        accessorKey: "csIssueType",
        header: tCS("columns.issueType"),
        cell: ({ row }) => {
          const id = row.original.id;
          const current = row.original.csIssueType;

          return (
            <Select
              value={current || ""}
              onValueChange={(v) => v && handleIssueTypeChange(id, v)}
            >
              <SelectTrigger className="h-7 w-[140px] text-xs">
                {current ? (
                  <span>{tIssue.has(current) ? tIssue(current) : current}</span>
                ) : (
                  <span className="text-muted-foreground">{tCS("select")}</span>
                )}
              </SelectTrigger>
              <SelectContent>
                {CS_ISSUE_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {tIssue.has(t) ? tIssue(t) : t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          );
        },
      },
      {
        id: "csComments",
        header: tCS("columns.csNotes"),
        cell: ({ row }) => {
          const order = row.original;
          const note = order.csNote;
          // An order flagged by a designer ticket has no CS note of its own:
          // show the designer's message right here in the list.
          const ticket = order.csTickets?.[0];
          return (
            <button
              onClick={() => setSheetOrder(order)}
              className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors text-left"
            >
              <MessageSquare className="h-3.5 w-3.5 shrink-0" />
              {note ? (
                <span className="max-w-[200px] truncate">{note}</span>
              ) : ticket ? (
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="shrink-0 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-medium text-blue-900">
                    {tCS("designerTickets.badge")}
                  </span>
                  <span className="max-w-[200px] truncate">
                    {ticket.message}
                  </span>
                </span>
              ) : (
                <span className="text-xs">{tCS("addNote")}</span>
              )}
            </button>
          );
        },
      },
      {
        id: "csOwner",
        header: tCS("columns.owner"),
        cell: ({ row }) => {
          const info = ownerItems?.[row.original.id];
          if (!info) return <span className="text-muted-foreground">-</span>;
          return (
            <div className="text-xs leading-tight">
              <div className="font-medium">
                {info.with.length ? info.with.join(", ") : tCS("byPerson.unassigned")}
              </div>
              {info.raisedBy && !info.with.includes(info.raisedBy) && (
                <div className="text-muted-foreground">
                  {tCS("byPerson.raisedBy", { name: info.raisedBy })}
                </div>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: "shopifyCreatedAt",
        header: tCS("columns.date"),
        cell: ({ row }) => (
          <span className="text-muted-foreground text-sm">
            {formatDate(row.getValue("shopifyCreatedAt"))}
          </span>
        ),
      },
      {
        id: "actions",
        header: tCS("columns.actions"),
        cell: ({ row }) => {
          const id = row.original.id;
          const loading = resolvingId === id;

          return (
            <div className="flex items-center gap-2">
              <Link href={`/orders/${id}`}>
                <Button size="sm" variant="outline">
                  {tCS("view")}
                </Button>
              </Link>
              <Button
                size="sm"
                variant="ghost"
                disabled={loading}
                onClick={() => handleResolve(id)}
                title="Remove CS flag"
              >
                {loading ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Flag className="h-3 w-3" />
                )}
                {tCS("resolve")}
              </Button>
            </div>
          );
        },
      },
    ],
    [resolvingId, handleResolve, handleIssueTypeChange, handlePriorityChange, tCS, tIssue, ownerItems]
  );

  const columnVisibility = useMemo(
    () =>
      isMobile
        ? {
            customerName: false,
            shopifyCreatedAt: false,
            csIssueType: false,
          }
        : undefined,
    [isMobile]
  );

  const { data: openTickets } = useSWR<{ length: number }[]>(
    "/api/cs-tickets?status=OPEN",
    fetcher
  );
  const openTicketCount = Array.isArray(openTickets) ? openTickets.length : 0;

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold">{tCS("fullTitle")}</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {tCS("flaggedDescription")}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setSort("csPriority", "desc")}
        >
          {tCS("sortByPriority")}
        </Button>
      </div>

      <Tabs defaultValue="flagged">
        <TabsList className="mb-4">
          <TabsTrigger value="flagged">{tCS("tabs.flagged")}</TabsTrigger>
          <TabsTrigger value="tickets">
            {tCS("tabs.designerTickets")}
            {openTicketCount > 0 && (
              <span className="ml-1.5 rounded-full bg-primary px-1.5 py-0.5 text-[10px] leading-none text-primary-foreground">
                {openTicketCount}
              </span>
            )}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="flagged">
          {owners && (owners.people.length > 0 || owners.unassigned > 0) && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">{tCS("byPerson.label")}</span>
              <OwnerChip active={!filters.csOwner} onClick={() => selectOwner(undefined)}>
                {tCS("byPerson.everyone")}
              </OwnerChip>
              {owners.people.map((p) => (
                <OwnerChip
                  key={p.username}
                  active={filters.csOwner?.toLowerCase() === p.username.toLowerCase()}
                  onClick={() => selectOwner(p.username)}
                >
                  {p.name} · {p.count}
                </OwnerChip>
              ))}
              {owners.unassigned > 0 && (
                <OwnerChip
                  active={filters.csOwner === "unassigned"}
                  onClick={() => selectOwner("unassigned")}
                >
                  {tCS("byPerson.unassigned")} · {owners.unassigned}
                </OwnerChip>
              )}
            </div>
          )}
          <DataTable
            columns={columns}
            data={orders}
            pagination={pagination}
            onPageChange={setPage}
            isLoading={isLoading}
            columnVisibility={columnVisibility}
          />
        </TabsContent>

        <TabsContent value="tickets">
          <DesignerTickets />
        </TabsContent>
      </Tabs>

      {/* CS Comment Sheet */}
      <Sheet
        open={!!sheetOrder}
        onOpenChange={(open) => {
          if (!open) setSheetOrder(null);
        }}
      >
        <SheetContent side="right" className="sm:max-w-md w-full flex flex-col">
          {sheetOrder && (
            <CommentSheet
              orderId={sheetOrder.id}
              orderNumber={sheetOrder.shopifyOrderNumber}
              customerName={sheetOrder.customerName}
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

/* ─── Person filter chip ────────────────────────────────────────── */

function OwnerChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={
        "rounded-full border px-3 py-1 text-xs transition-colors " +
        (active
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background text-muted-foreground hover:text-foreground")
      }
    >
      {children}
    </button>
  );
}

/* ─── Comment Sheet ─────────────────────────────────────────────── */

function CommentSheet({
  orderId,
  orderNumber,
  customerName,
}: {
  orderId: string;
  orderNumber: string | null;
  customerName: string | null;
}) {
  const tCS = useTranslations("csQueue");
  const tCommon = useTranslations("common");
  const tOD = useTranslations("orderDetail");

  const {
    data: comments,
    mutate,
  } = useSWR<CsCommentWithUser[]>(
    `/api/orders/${orderId}/cs-comments`,
    fetcher
  );

  const [content, setContent] = useState("");
  const [mentions, setMentions] = useState<string[]>([]);
  const [attachments, setAttachments] = useState<
    { url: string; filename: string }[]
  >([]);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const formData = new FormData();
        formData.append("file", file);

        const res = await fetch("/api/upload/cs", {
          method: "POST",
          body: formData,
        });

        if (!res.ok) {
          const data = await res.json();
          throw new Error(data.error || "Upload failed");
        }

        const data = await res.json();
        setAttachments((prev) => [
          ...prev,
          { url: data.url, filename: data.filename },
        ]);
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to upload file"
      );
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleSubmit = async () => {
    if (!content.trim() && attachments.length === 0) return;

    setSubmitting(true);
    try {
      const res = await fetch(`/api/orders/${orderId}/cs-comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: content.trim(),
          attachments: attachments.map((a) => a.url),
          mentions,
        }),
      });
      if (!res.ok) throw new Error("Failed");
      setContent("");
      setMentions([]);
      setAttachments([]);
      mutate();
      toast.success("Comment added");
    } catch {
      toast.error("Failed to add comment");
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <>
      <SheetHeader>
        <SheetTitle>
          {tCS("csNotes")} — #{orderNumber || orderId.slice(0, 8)}
        </SheetTitle>
        <SheetDescription>{customerName || tCS("unknownCustomer")}</SheetDescription>
      </SheetHeader>

      {/* New comment form */}
      <div className="px-4 space-y-2">
        <MentionInput
          value={content}
          onChange={setContent}
          mentions={mentions}
          onMentionsChange={setMentions}
          placeholder={tCS("addCommentPlaceholder")}
          rows={3}
          className="text-sm"
          onSubmit={handleSubmit}
        />

        {/* Attachment previews */}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {attachments.map((att, i) => (
              <div
                key={i}
                className="flex items-center gap-1 rounded bg-muted px-2 py-1 text-xs"
              >
                <AttachmentIcon filename={att.filename} />
                <span className="max-w-[120px] truncate">{att.filename}</span>
                <button
                  onClick={() =>
                    setAttachments((prev) => prev.filter((_, j) => j !== i))
                  }
                  className="text-muted-foreground hover:text-foreground ml-1"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            accept="image/png,image/jpeg,image/webp,application/pdf"
            multiple
            onChange={handleFileUpload}
          />
          <Button
            size="sm"
            variant="outline"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
          >
            {uploading ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Paperclip className="h-3 w-3" />
            )}
            {uploading ? tCommon("uploading") : tOD("attach")}
          </Button>
          <Button
            size="sm"
            onClick={handleSubmit}
            disabled={submitting || (!content.trim() && attachments.length === 0)}
          >
            {submitting ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Send className="h-3 w-3" />
            )}
            {tOD("send")}
          </Button>
        </div>
      </div>

      {/* Comments list, with the order's designer tickets (if any) on top */}
      <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-3">
        <DesignerTickets orderId={orderId} />
        {!comments ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : comments.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-8">
            {tCS("noComments")}
          </p>
        ) : (
          comments.map((comment) => (
            <CommentItem key={comment.id} comment={comment} />
          ))
        )}
      </div>
    </>
  );
}

/* ─── Comment Item ──────────────────────────────────────────────── */

function CommentItem({ comment }: { comment: CsCommentWithUser }) {
  const tCommon = useTranslations("common");

  const userName =
    comment.user?.displayName || comment.user?.username || tCommon("system");

  return (
    <div className="rounded-md border p-3 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">{userName}</span>
        <span className="text-xs text-muted-foreground">
          {timeAgo(comment.createdAt)}
        </span>
      </div>
      {comment.content && (
        <p className="text-sm whitespace-pre-wrap">
          {comment.content.split(/(@\S+)/g).map((part, i) =>
            part.startsWith("@") ? (
              <span key={i} className="font-medium text-primary">{part}</span>
            ) : (
              part
            )
          )}
        </p>
      )}
      {comment.attachments.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {comment.attachments.map((url, i) => {
            const filename = url.split("/").pop() || "file";
            return (
              <a
                key={i}
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1 rounded bg-muted px-2 py-1 text-xs text-blue-600 hover:underline"
              >
                <AttachmentIcon filename={filename} />
                <span className="max-w-[150px] truncate">{decodeFilename(filename)}</span>
              </a>
            );
          })}
        </div>
      )}
    </div>
  );
}

function AttachmentIcon({ filename }: { filename: string }) {
  const isImage = /\.(png|jpe?g|webp)$/i.test(filename);
  if (isImage) return <ImageIcon className="h-3 w-3 shrink-0" />;
  return <FileText className="h-3 w-3 shrink-0" />;
}

function decodeFilename(filename: string): string {
  return filename.replace(/^\d{10,}-/, "");
}
