#!/usr/bin/env bash
# Phase 2 E2E: seeded "Ship Feature" workflow → execute → poll → events → trace.
# Requires: backend running, Postgres up, opencode-runtime image built, and a
# provider API key with credits in backend/.env.
#
# The GitHub MCP OAuth flow is interactive (browser consent) — connect it from
# the dashboard MCP page, then trigger a run whose task uses a tool_call; the
# TOOL_CALL event will appear in /events and the trace.
set -euo pipefail

API=${API:-http://localhost:3001}
EMAIL="e2e-p2-$(date +%s)@acme.dev"

jqr() { python3 -c "import sys,json;print(json.load(sys.stdin)$1)"; }

echo "==> 1. Register tenant"
TOKEN=$(curl -sf -X POST "$API/api/auth/register" -H 'Content-Type: application/json' \
  -d "{\"name\":\"P2 Runner\",\"email\":\"$EMAIL\",\"password\":\"password-123\",\"organization\":\"P2 Org\"}" \
  | jqr "['token']")
AUTH="Authorization: Bearer $TOKEN"

echo "==> 2. Create workspace (seeds 5 agents + the Ship Feature workflow)"
WS_ID=$(curl -sf -X POST "$API/api/workspaces" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"name":"p2-workspace"}' | jqr "['workspace']['id']")
WORKFLOW_ID=$(curl -sf "$API/api/workspaces/$WS_ID/workflows" -H "$AUTH" \
  | jqr "['workflows'][0]['id']")
echo "    workspace $WS_ID / workflow $WORKFLOW_ID (Ship Feature)"

echo "==> 3. Execute the workflow"
EXEC_ID=$(curl -sf -X POST "$API/api/workflows/$WORKFLOW_ID/executions" -H "$AUTH" \
  -H 'Content-Type: application/json' \
  -d '{"input":"Add a hello.ts file that prints Hello P2 Org, with a matching test."}' \
  | jqr "['executionId']")
echo "    execution: $EXEC_ID (202 PENDING)"

echo "==> 4. Poll (workflow of 4 steps — this takes a few minutes with a real LLM)"
for _ in $(seq 1 400); do
  STATUS=$(curl -sf "$API/api/workflow-executions/$EXEC_ID" -H "$AUTH" | jqr "['execution']['status']")
  STEP=$(curl -sf "$API/api/workflow-executions/$EXEC_ID" -H "$AUTH" | jqr "['execution'].get('currentStepOrder')")
  echo "    status: $STATUS (step $STEP)"
  case "$STATUS" in SUCCEEDED|FAILED|CANCELLED) break;; esac
  sleep 3
done

echo "==> 5. Execution detail (per-step summaries, aggregated cost)"
curl -sf "$API/api/workflow-executions/$EXEC_ID" -H "$AUTH" | python3 -m json.tool | head -40

echo "==> 6. Events of the first step run (gapless seq)"
RUN_ID=$(curl -sf "$API/api/workflow-executions/$EXEC_ID" -H "$AUTH" | jqr "['execution']['steps'][0]['runId']")
curl -sf "$API/api/runs/$RUN_ID/events?limit=20" -H "$AUTH" | python3 -m json.tool | head -40

echo "==> 7. Trace of the execution"
curl -sf "$API/api/workflow-executions/$EXEC_ID/trace?eventsLimit=50" -H "$AUTH" \
  | python3 -c "import sys,json;t=json.load(sys.stdin);print('steps:',len(t['steps']),'| total cost: $', t['costs']['costUsd'])"

[ "$STATUS" = "SUCCEEDED" ] && echo "==> PHASE 2 E2E OK" || { echo "==> PHASE 2 E2E ended: $STATUS"; exit 1; }
