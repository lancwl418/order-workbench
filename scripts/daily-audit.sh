#!/bin/zsh
# Daily order audit wrapper — run by cron; notifies on problems.
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
cd "$HOME/Desktop/工作台/order-workbench" || exit 2
LOG="logs/audit-$(date +%Y%m%d).log"
npx tsx scripts/daily-order-audit.ts 3 > "$LOG" 2>&1
CODE=$?
if [ $CODE -eq 1 ]; then
  N=$(grep -c '❌' "$LOG")
  osascript -e "display notification \"发现 $N 个问题,看 $LOG\" with title \"订单核对 ❌\" sound name \"Basso\""
elif [ $CODE -ne 0 ]; then
  osascript -e "display notification \"脚本本身跑挂了,看 $LOG\" with title \"订单核对出错\" sound name \"Basso\""
fi
# keep 30 days of logs
find logs -name 'audit-*.log' -mtime +30 -delete 2>/dev/null
exit $CODE
