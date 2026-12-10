"use client";

import { useState } from "react";
import useSWR from "swr";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { timeAgo } from "@/lib/utils";
import {
  Check,
  ExternalLink,
  Loader2,
  RotateCcw,
  Send,
} from "lucide-react";

/**
 * Designer tickets — messages designers send from the gangsheet app, shown
 * to CS alongside the flagged-orders queue. Replies written here are read
 * back by the gangsheet app, so the designer sees the answer in place.
 */

type TicketReply = {
  id: string;
  content: string;
  createdAt: string;
  user: { displayName: string | null; username: string } | null;
};

type Ticket = {
  id: string;
  message: string;
  designId: string | null;
  designLabel: string | null;
  designImageUrl: string | null;
  status: "OPEN" | "RESOLVED";
  createdBy: string | null;
  createdAt: string;
  order: {
    id: string;
    shopifyOrderNumber: string | null;
    customerName: string | null;
    internalStatus: string;
  };
  replies: TicketReply[];
};

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export function DesignerTickets({ orderId }: { orderId?: string }) {
  const t = useTranslations("csQueue.designerTickets");
  const [filter, setFilter] = useState<"OPEN" | "RESOLVED" | "ALL">(
    orderId ? "ALL" : "OPEN"
  );

  const params = new URLSearchParams();
  if (filter !== "ALL") params.set("status", filter);
  if (orderId) params.set("orderId", orderId);
  const query = params.toString();

  const { data: tickets, mutate, isLoading } = useSWR<Ticket[]>(
    `/api/cs-tickets${query ? `?${query}` : ""}`,
    fetcher
  );

  // Embedded for one order (order page, CS-queue note sheet): stay quiet
  // while loading and when the order has no tickets at all.
  if (orderId && (isLoading || !Array.isArray(tickets) || tickets.length === 0)) {
    return null;
  }

  return (
    <div className="space-y-4">
      {!orderId && (
        <div className="flex items-center gap-2">
          {(["OPEN", "RESOLVED", "ALL"] as const).map((f) => (
            <Button
              key={f}
              size="sm"
              variant={filter === f ? "default" : "outline"}
              onClick={() => setFilter(f)}
            >
              {t(`filter.${f.toLowerCase()}`)}
            </Button>
          ))}
        </div>
      )}

      {isLoading || !tickets ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : !Array.isArray(tickets) || tickets.length === 0 ? (
        <p className="text-sm text-muted-foreground text-center py-12">
          {t("empty")}
        </p>
      ) : (
        <div className="space-y-3">
          {tickets.map((ticket) => (
            <TicketCard key={ticket.id} ticket={ticket} onChanged={() => mutate()} />
          ))}
        </div>
      )}
    </div>
  );
}

function TicketCard({
  ticket,
  onChanged,
}: {
  ticket: Ticket;
  onChanged: () => void;
}) {
  const t = useTranslations("csQueue.designerTickets");
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [updating, setUpdating] = useState(false);

  const orderLabel =
    ticket.order.shopifyOrderNumber || ticket.order.id.slice(0, 8);

  const handleReply = async () => {
    if (!reply.trim()) return;
    setSending(true);
    try {
      const res = await fetch(`/api/cs-tickets/${ticket.id}/replies`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: reply.trim() }),
      });
      if (!res.ok) throw new Error("Failed");
      setReply("");
      onChanged();
      toast.success(t("replySent"));
    } catch {
      toast.error(t("replyFailed"));
    } finally {
      setSending(false);
    }
  };

  const handleStatus = async (status: "OPEN" | "RESOLVED") => {
    setUpdating(true);
    try {
      const res = await fetch(`/api/cs-tickets/${ticket.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error("Failed");
      onChanged();
    } catch {
      toast.error(t("statusFailed"));
    } finally {
      setUpdating(false);
    }
  };

  return (
    <div className="rounded-lg border p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Link
              href={`/orders/${ticket.order.id}`}
              className="font-medium text-primary hover:underline"
            >
              #{orderLabel}
            </Link>
            {ticket.order.customerName && (
              <span className="text-sm text-muted-foreground truncate">
                {ticket.order.customerName}
              </span>
            )}
            <Badge variant={ticket.status === "OPEN" ? "default" : "secondary"}>
              {t(`status.${ticket.status.toLowerCase()}`)}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {ticket.createdBy
              ? t("fromDesigner", { name: ticket.createdBy })
              : t("fromApp")}{" "}
            · {timeAgo(ticket.createdAt)}
            {ticket.designLabel && <> · {ticket.designLabel}</>}
          </p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          disabled={updating}
          onClick={() =>
            handleStatus(ticket.status === "OPEN" ? "RESOLVED" : "OPEN")
          }
        >
          {updating ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : ticket.status === "OPEN" ? (
            <Check className="h-3 w-3" />
          ) : (
            <RotateCcw className="h-3 w-3" />
          )}
          {ticket.status === "OPEN" ? t("markResolved") : t("reopen")}
        </Button>
      </div>

      <div className="flex gap-3">
        {ticket.designImageUrl && (
          <a
            href={ticket.designImageUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0"
            title={ticket.designLabel || undefined}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={ticket.designImageUrl}
              alt={ticket.designLabel || "Design"}
              className="h-20 w-20 rounded border object-contain bg-muted/30"
            />
          </a>
        )}
        <p className="text-sm whitespace-pre-wrap flex-1">{ticket.message}</p>
      </div>

      {ticket.designImageUrl && (
        <a
          href={ticket.designImageUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline"
        >
          <ExternalLink className="h-3 w-3" />
          {t("openImage")}
        </a>
      )}

      {ticket.replies.length > 0 && (
        <div className="space-y-2 border-l-2 pl-3 ml-1">
          {ticket.replies.map((r) => (
            <div key={r.id} className="text-sm">
              <span className="font-medium">
                {r.user?.displayName || r.user?.username || t("csTeam")}
              </span>{" "}
              <span className="text-xs text-muted-foreground">
                {timeAgo(r.createdAt)}
              </span>
              <p className="whitespace-pre-wrap">{r.content}</p>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-end gap-2">
        <Textarea
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          placeholder={t("replyPlaceholder")}
          rows={1}
          className="text-sm min-h-9"
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              handleReply();
            }
          }}
        />
        <Button
          size="sm"
          onClick={handleReply}
          disabled={sending || !reply.trim()}
        >
          {sending ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Send className="h-3 w-3" />
          )}
          {t("reply")}
        </Button>
      </div>
    </div>
  );
}
