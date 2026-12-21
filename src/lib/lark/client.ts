/**
 * Lark (Feishu) self-built app client — same app and conventions as IdeaMax
 * Hub (ideamax-hub server/integrations/lark.ts): app_id/app_secret →
 * tenant_access_token (cached), messages via im/v1. LARK_API_BASE selects the
 * region (https://open.larksuite.com for Lark, default Feishu).
 *
 * Unconfigured = every call is a no-op, so local dev and the period before
 * the env vars are set behave exactly as today.
 */

const API_BASE = () => process.env.LARK_API_BASE ?? "https://open.feishu.cn";

export function larkEnabled(): boolean {
  return Boolean(process.env.LARK_APP_ID && process.env.LARK_APP_SECRET);
}

let cachedToken: { token: string; expiresAt: number } | null = null;

async function tenantToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt) return cachedToken.token;
  const res = await fetch(`${API_BASE()}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      app_id: process.env.LARK_APP_ID,
      app_secret: process.env.LARK_APP_SECRET,
    }),
    signal: AbortSignal.timeout(8000),
  });
  const data = (await res.json()) as {
    code: number;
    msg: string;
    tenant_access_token?: string;
    expire?: number;
  };
  if (data.code !== 0 || !data.tenant_access_token) {
    throw new Error(`Lark token failed: ${data.code} ${data.msg}`);
  }
  cachedToken = {
    token: data.tenant_access_token,
    // refresh 5 minutes before expiry
    expiresAt: Date.now() + (data.expire ?? 7200) * 1000 - 5 * 60 * 1000,
  };
  return cachedToken.token;
}

export type LarkMessage =
  | { msg_type: "text"; content: { text: string } }
  | { msg_type: "interactive"; content: Record<string, unknown> };

export type LarkReceiveIdType = "chat_id" | "open_id" | "email";

export interface LarkSendResult {
  ok: boolean;
  messageId?: string;
  error?: string;
}

async function post(path: string, body: unknown): Promise<LarkSendResult> {
  if (!larkEnabled()) return { ok: false, error: "lark_not_configured" };
  try {
    const token = await tenantToken();
    const res = await fetch(`${API_BASE()}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json()) as { code: number; msg: string; data?: { message_id?: string } };
    if (data.code !== 0) return { ok: false, error: `${data.code} ${data.msg}` };
    return { ok: true, messageId: data.data?.message_id };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Send to a group (chat_id), a person (open_id) or a person by company email. */
export function sendLarkMessage(
  receiveId: string,
  receiveIdType: LarkReceiveIdType,
  message: LarkMessage
): Promise<LarkSendResult> {
  return post(`/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`, {
    receive_id: receiveId,
    msg_type: message.msg_type,
    content: JSON.stringify(message.content),
  });
}

/** Reply under an earlier message, so a ticket's updates stay in one thread. */
export function replyLarkMessage(messageId: string, message: LarkMessage): Promise<LarkSendResult> {
  return post(`/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`, {
    msg_type: message.msg_type,
    content: JSON.stringify(message.content),
  });
}

/** Markdown card with an optional primary button that deep-links back. */
export function markdownCard(
  title: string,
  md: string,
  template = "blue",
  action?: { text: string; url: string }
): LarkMessage {
  const elements: Record<string, unknown>[] = [{ tag: "markdown", content: md }];
  if (action) {
    elements.push({
      tag: "action",
      actions: [
        {
          tag: "button",
          text: { tag: "plain_text", content: action.text },
          type: "primary",
          url: action.url,
        },
      ],
    });
  }
  return {
    msg_type: "interactive",
    content: {
      config: { wide_screen_mode: true },
      header: { title: { tag: "plain_text", content: title }, template },
      elements,
    },
  };
}
