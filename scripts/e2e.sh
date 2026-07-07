#!/usr/bin/env bash
# E2E walkthrough: token → workspace → run the developer agent → poll →
# output → cost summary. Requires: backend running (npm run dev), Postgres up,
# opencode-runtime image built, and a provider API key in backend/.env.
set -euo pipefail

API=${API:-http://localhost:3001}
EMAIL="e2e-$(date +%s)@acme.dev"
PASSWORD="password-123"

jqr() { python3 -c "import sys,json;print(json.load(sys.stdin)$1)"; }

echo "==> 1. Register tenant + get token"
TOKEN=$(curl -sf -X POST "$API/api/auth/register" \
  -H 'Content-Type: application/json' \
  -d "{\"name\":\"E2E Runner\",\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\",\"organization\":\"E2E Org\"}" \
  | jqr "['token']")
AUTH="Authorization: Bearer $TOKEN"
echo "    token: ${TOKEN:0:24}…"

echo "==> 2. Create workspace (provisions container + volume, seeds 3 agents)"
WS=$(curl -sf -X POST "$API/api/workspaces" -H "$AUTH" \
  -H 'Content-Type: application/json' -d '{"name":"e2e-workspace"}')
WS_ID=$(echo "$WS" | jqr "['workspace']['id']")
WS_STATUS=$(echo "$WS" | jqr "['workspace']['status']")
echo "    workspace $WS_ID → $WS_STATUS"

echo "==> 3. Find the developer agent"
AGENT_ID=$(curl -sf "$API/api/workspaces/$WS_ID/agents" -H "$AUTH" \
  | python3 -c "import sys,json;a=[x for x in json.load(sys.stdin)['agents'] if x['type']=='DEVELOPER'];print(a[0]['id'])")
echo "    agent: $AGENT_ID"

echo "==> 4. Run: Create hello.ts that prints Hello E2E Org"
RUN_ID=$(curl -sf -X POST "$API/api/workspaces/$WS_ID/runs" -H "$AUTH" \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: e2e-$(date +%s)" \
  -d "{\"agentId\":\"$AGENT_ID\",\"input\":\"Create hello.ts that prints Hello E2E Org\",\"timeoutMs\":600000}" \
  | jqr "['runId']")
echo "    run: $RUN_ID (202 QUEUED)"

echo "==> 5. Poll the run"
for _ in $(seq 1 120); do
  STATUS=$(curl -sf "$API/api/runs/$RUN_ID" -H "$AUTH" | jqr "['run']['status']")
  echo "    status: $STATUS"
  case "$STATUS" in SUCCEEDED|FAILED|TIMEOUT|CANCELLED) break;; esac
  sleep 2
done

echo "==> 6. Run detail (output, tokens, cost)"
curl -sf "$API/api/runs/$RUN_ID" -H "$AUTH" | python3 -m json.tool

echo "==> 7. Cost summary"
curl -sf "$API/api/costs/summary?groupBy=model" -H "$AUTH" | python3 -m json.tool

[ "$STATUS" = "SUCCEEDED" ] && echo "==> E2E OK" || { echo "==> E2E FAILED ($STATUS)"; exit 1; }
