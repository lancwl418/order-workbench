// Next.js instrumentation hook — runs once when the server boots.
// Schedules the supplier status sync (catches factory rejections, 反审回电商)
// so no external cron job is needed. Terminal orders (shipped/closed/
// refunded) are already excluded by syncSupplierStatuses.

const DEFAULT_INTERVAL_MINUTES = 120;

const CS_EVENTS_INTERVAL_MINUTES = 2;

// Customer-service events → Lark (and the daily CS summary). A no-op until the
// Lark env vars are set; pending events are also retried here.
function scheduleCsEvents() {
  if (process.env.CS_EVENTS_DISPATCH_DISABLED === "1") return;
  const g = globalThis as typeof globalThis & { __csEventsTimer?: NodeJS.Timeout };
  if (g.__csEventsTimer) return;

  const run = async () => {
    try {
      const { dispatchPendingCsEvents, maybeRecordDailyDigest } = await import("@/modules/cs");
      await maybeRecordDailyDigest();
      const r = await dispatchPendingCsEvents();
      if (r.delivered || r.failed || r.expired) {
        console.log(
          `[cs-events] delivered=${r.delivered} failed=${r.failed} skipped=${r.skipped} expired=${r.expired}`
        );
      }
    } catch (e) {
      console.error("[cs-events] failed:", e);
    }
  };
  g.__csEventsTimer = setInterval(run, CS_EVENTS_INTERVAL_MINUTES * 60 * 1000);
}

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  scheduleCsEvents();
  if (process.env.SUPPLIER_STATUS_SYNC_DISABLED === "1") return;

  // Survive hot reloads in dev without stacking timers
  const g = globalThis as typeof globalThis & { __supplierStatusSyncTimer?: NodeJS.Timeout };
  if (g.__supplierStatusSyncTimer) return;

  const intervalMinutes =
    Number(process.env.SUPPLIER_STATUS_SYNC_INTERVAL_MINUTES) || DEFAULT_INTERVAL_MINUTES;

  const run = async () => {
    try {
      const { syncSupplierStatuses } = await import("@/lib/suppliers/push-service");
      const result = await syncSupplierStatuses();
      if (result.checked > 0 || result.errors.length > 0) {
        console.log(
          `[supplier-status-sync] checked=${result.checked} updated=${result.updated} rejected=${result.rejected}` +
            (result.errors.length ? ` errors=${JSON.stringify(result.errors)}` : "")
        );
      }
    } catch (e) {
      console.error("[supplier-status-sync] failed:", e);
    }
  };

  g.__supplierStatusSyncTimer = setInterval(run, intervalMinutes * 60 * 1000);
  // First pass shortly after boot so a fresh deploy catches up quickly
  setTimeout(run, 60 * 1000);

  console.log(`[supplier-status-sync] scheduled every ${intervalMinutes} minutes`);
}
