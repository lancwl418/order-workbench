# Exec ops summary and customer-service → Lark

Two additions, both inert until their env vars are set.

## 1. Ops summary for exec.idea-max.com

`GET /api/exec/ops-summary?period=today|mtd|last` returns a read-only snapshot:
orders (created, revenue, open, by status), fulfillment time (first shipment
minus order time, avg and P90 days, open orders older than 3 days), print
queue, labels, open logistics exceptions (by type / severity, oldest), factory
pushes (placed not pushed, send-backs open), customer service (queue, open
designer tickets, oldest ticket, customer responses waiting), failed gift
pushes, and a traffic-light `health` for supply chain and customer service
(thresholds in `src/lib/ops/health.ts`). Periods use Los Angeles time.

Auth: a workbench session, or `Authorization: Bearer <EXEC_API_TOKEN>` for the
exec server. The token is separate from `AGENT_API_TOKEN`.

Login is unchanged (username + password). `users.email` links an account to
the same person in Lark and in exec; fill it with
`node scripts/link-user-emails.mjs` (dry run) then `--apply`.

## 2. Customer service → Lark

Every CS action is recorded in the `cs_events` outbox (`src/modules/cs`):

| Event | Lark |
| --- | --- |
| `cs.ticket_created` (designer ticket) | card in the CS group |
| `cs.order_flagged` (manual or by comment) | card in the CS group |
| `cs.mention` (@ in a CS comment) | card in the CS group with a real Lark @ of each mentioned person (by linked email; people without one are named in plain text). No direct message. |
| `cs.customer_responded` (reship / refund / contact support) | card in the CS group |
| `cs.ticket_replied`, `cs.ticket_status` | reply in the ticket's thread |
| `cs.daily_digest` | morning summary in the CS group (`CS_DIGEST_HOUR`, default 9, LA time): totals, then open CS-queue orders grouped by who they sit with (latest comment @mention, else whoever commented, flagged or replied last; @ of each person with a linked email), plus Unassigned. See `src/modules/cs/owners.ts`. |

The server delivers pending events every 2 minutes (`src/instrumentation.ts`);
`/api/cron/cs-events` (Bearer `CRON_SECRET`) does the same for an external
cron. Events older than 24 hours are not delivered, so turning Lark on does
not replay history. Each event carries an order snapshot and there is no
foreign key to `orders`, so a future standalone CS system can consume the
same stream.

It uses the same Lark app as IdeaMax Hub.

## Env vars (order-workbench service)

| Variable | Value |
| --- | --- |
| `EXEC_API_TOKEN` | new random secret; the same value goes on the exec service |
| `LARK_APP_ID` | copy from the ideamax-hub service |
| `LARK_APP_SECRET` | copy from the ideamax-hub service |
| `LARK_API_BASE` | copy from the ideamax-hub service |
| `LARK_CS_CHAT_ID` | the CS group's chat id (add the bot to the group first) |
| `CS_DIGEST_HOUR` | optional, default 9 |
| `CS_OWNER_USERNAME` | optional, default `angel` (in-app "flagged" notifications) |

Database: run the `20261221000000_user_email_cs_events` migration before the
code that uses it goes live (the Render build does not run migrations).
