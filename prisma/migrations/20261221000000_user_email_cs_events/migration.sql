-- Link workbench accounts to company emails (login is unchanged) and add the
-- customer-service event outbox used for Lark notifications.
-- IF NOT EXISTS: safe to re-run if pre-applied through the pooler.

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_key" ON "users"("email");

CREATE TABLE IF NOT EXISTS "cs_events" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "order_id" TEXT,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "delivered_at" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "skipped_reason" TEXT,
    "external_ref" TEXT,
    CONSTRAINT "cs_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "cs_events_delivered_at_created_at_idx" ON "cs_events"("delivered_at", "created_at");
CREATE INDEX IF NOT EXISTS "cs_events_order_id_idx" ON "cs_events"("order_id");
