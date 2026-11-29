#!/bin/sh
# 看门狗：桥挂了就拉起来。
DIR="/root/workspace/xj-bridge"
HOME_DIR="${HOME:-/root}/.dsh/xj-bridge"
LOG="$HOME_DIR/watchdog.log"
PIDF="$HOME_DIR/watchdog.pid"
WORKER="${XJ_WORKER_URL:-https://xiaoji.bjin3449.workers.dev}"
mkdir -p "$HOME_DIR"
echo $$ > "$PIDF"
echo "$(date '+%F %T') 看门狗启动 pid=$$ 间隔 30 秒 worker=$WORKER" >> "$LOG"
while true; do
  if ! pgrep -f "node .*xj-bridge\.mjs" >/dev/null 2>&1; then
    echo "$(date '+%F %T') 桥不在，拉起" >> "$LOG"
    cd "$DIR" 2>/dev/null || true
    XJ_WORKER_URL="$WORKER" nohup node "$DIR/xj-bridge.mjs" >> "$HOME_DIR/bridge.log" 2>&1 &
    sleep 3
  fi
  sleep 30
done
