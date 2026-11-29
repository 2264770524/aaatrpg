#!/bin/sh
# 启动施工桥。用法：XJ_WORKER_URL=https://xxx TB=... ./start.sh
set -e
DIR=$(cd "$(dirname "$0")" && pwd)
[ -n "$XJ_WORKER_URL" ] || echo "提示：没设 XJ_WORKER_URL，只开本地 HTTP 模式（页面直连用）"
exec node "$DIR/xj-bridge.mjs"
