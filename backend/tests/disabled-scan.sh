#!/usr/bin/env bash
set -euo pipefail
# Local only. Never deploy, call Gemini, send receipts, or use real tokens.
log="$(mktemp)"
../node_modules/.bin/wrangler dev --local --port 8789 >"$log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; rm -f "$log"' EXIT
for i in {1..45}; do
  if curl -fsS http://127.0.0.1:8789/health > /dev/null 2>&1; then break; fi
  if ! kill -0 "$pid" 2>/dev/null; then cat "$log"; exit 1; fi
  sleep 1
done
health="$(curl -fsS http://127.0.0.1:8789/health)"
node -e 'const assert=require("node:assert/strict"); assert.deepEqual(JSON.parse(process.argv[1]),{status:"ok",scanning:false})' "$health"
status="$(curl -sS -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8789/scan)"
test "$status" = 503
status="$(curl -sS -o /dev/null -w '%{http_code}' -X POST -H 'Authorization: Bearer synthetic' -H 'X-Firebase-AppCheck: synthetic' http://127.0.0.1:8789/scan)"
test "$status" = 503
status="$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8789/scan-credits)"
test "$status" = 503
echo "Local Worker health and disabled scan route verified."
