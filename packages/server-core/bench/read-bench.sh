#!/usr/bin/env bash
# 3.0.0 (plan 12 phase 20): large parallel reads with oha against bench/read-server.ts (Node). Needs oha and the local MongoDB.
#   packages/server-core/bench/read-bench.sh [seconds per case, default 10]
set -euo pipefail
cd "$(dirname "$0")/../../.."
SECONDS_PER_CASE="${1:-10}"
PORT="${PORT:-3911}"
LOG="$(mktemp)"
PORT="$PORT" RESPONSE_COMPRESSION="${RESPONSE_COMPRESSION:-false}" node_modules/.bin/jiti packages/server-core/bench/read-server.ts > "$LOG" 2>&1 &
SERVER=$!
trap 'kill -TERM $SERVER 2>/dev/null; wait $SERVER 2>/dev/null; rm -f "$LOG"' EXIT
for _ in $(seq 1 60); do grep -q READY "$LOG" && break; sleep 1; done
BASE="http://127.0.0.1:$PORT"
AUTH="authorization: Basic $(printf 'bench:bench' | base64)"
DOCS="$BASE/mongodb/collections/bench_orders/documents"
run() {
  local name="$1" url="$2" extra="${3:-x-bench: 1}"
  local bytes gzip
  bytes=$(curl -s -H "$AUTH" "$url" | wc -c | tr -d ' ')
  gzip=$(curl -s -H "$AUTH" "$url" | gzip -c | wc -c | tr -d ' ')
  local stats
  stats=$(oha -z "${SECONDS_PER_CASE}s" -c 32 --no-tui --output-format json -H "$AUTH" -H "$extra" "$url" | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{const r=JSON.parse(t);const p=r.latencyPercentiles;console.log(`${r.summary.requestsPerSec.toFixed(0)} req/s  p50 ${(p.p50*1000).toFixed(1)} ms  p99 ${(p.p99*1000).toFixed(1)} ms  ok ${r.summary.successRate}`)})')
  printf '%-34s %8s B  gzip %7s B  %s\n' "$name" "$bytes" "$gzip" "$stats"
}
run 'list 100 (default count)' "$DOCS?rowsPerPage=100"
run 'list 1000' "$DOCS?rowsPerPage=1000"
run 'list 1000 count=none' "$DOCS?rowsPerPage=1000&count=none"
run 'list 1000 canonical EJSON' "$DOCS?rowsPerPage=1000&extendedJson=canonical"
run 'list 1000 expand customerId' "$DOCS?rowsPerPage=1000&expand=customerId"
run 'find filter status:open 1000' "$DOCS?rowsPerPage=1000&filter=status:open"
if [ "${RESPONSE_COMPRESSION:-false}" = true ]; then
  run 'list 1000 gzip (RESPONSE_COMPRESSION)' "$DOCS?rowsPerPage=1000" 'accept-encoding: gzip'
  run 'list 100 gzip (RESPONSE_COMPRESSION)' "$DOCS?rowsPerPage=100" 'accept-encoding: gzip'
fi
