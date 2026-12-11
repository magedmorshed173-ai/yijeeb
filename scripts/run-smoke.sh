#!/usr/bin/env bash
# يبدأ خادمًا معزولًا ويشغّل اختبار الدخان HTTP — للاستخدام في CI
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
rm -rf /tmp/yijtest /tmp/yijsmoke.log /tmp/yijsmoke.pid
mkdir -p /tmp/yijtest
cd "$ROOT/server"
PORT=3199 DATA_DIR=/tmp/yijtest JWT_SECRET=ci-smoke-secret node server.js >/tmp/yijsmoke.log 2>&1 &
PID=$!
trap 'kill "$PID" 2>/dev/null || true; rm -rf /tmp/yijtest /tmp/yijsmoke.log /tmp/yijsmoke.pid' EXIT
for _ in $(seq 1 80); do
  if curl -sf http://127.0.0.1:3199/health >/dev/null 2>&1; then break; fi
  sleep 0.2
done
cd "$ROOT"
bash scripts/smoke-test.sh
