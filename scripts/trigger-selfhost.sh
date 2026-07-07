#!/usr/bin/env bash
# Boots a self-hosted Trigger.dev v4 instance (official hosting/docker stack:
# webapp :8030 + supervisor + registry :5000 + MinIO :9000).
#
# Usage:
#   bash scripts/trigger-selfhost.sh up       # clone (first time) + start
#   bash scripts/trigger-selfhost.sh logs     # follow webapp logs (magic-link login)
#   bash scripts/trigger-selfhost.sh token    # grab the worker token, patch .env, restart worker
#   bash scripts/trigger-selfhost.sh down     # stop everything
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/.trigger-selfhost"
HOSTING="$DIR/hosting/docker"

clone_if_needed() {
  if [ ! -d "$HOSTING" ]; then
    echo "==> Cloning the official Trigger.dev repo (shallow)…"
    git clone --depth=1 https://github.com/triggerdotdev/trigger.dev "$DIR"
  fi
  if [ ! -f "$HOSTING/.env" ]; then
    cp "$HOSTING/.env.example" "$HOSTING/.env"
    echo "==> Created $HOSTING/.env from the example (dev defaults)."
  fi
}

case "${1:-up}" in
  up)
    clone_if_needed
    echo "==> Starting webapp + worker stacks…"
    (cd "$HOSTING" && docker compose -f webapp/docker-compose.yml -f worker/docker-compose.yml -f "$ROOT/scripts/trigger-port-overrides.yml" up -d)
    echo ""
    echo "Webapp:  http://localhost:8030"
    echo "Login:   magic link — run 'bash scripts/trigger-selfhost.sh logs' and open the printed URL."
    echo "Worker:  if the worker complains about a token, run 'bash scripts/trigger-selfhost.sh token'."
    ;;
  logs)
    (cd "$HOSTING" && docker compose -f webapp/docker-compose.yml logs -f webapp | grep -Ei --line-buffered 'magic|login|http://localhost:8030' )
    ;;
  token)
    clone_if_needed
    TOKEN=$(cd "$HOSTING" && docker compose -f webapp/docker-compose.yml logs webapp 2>/dev/null \
      | grep -oE 'tr_wgt_[A-Za-z0-9]+' | tail -1 || true)
    if [ -z "$TOKEN" ]; then
      echo "No worker token found in webapp logs yet — is the webapp up?"
      exit 1
    fi
    if grep -q '^TRIGGER_WORKER_TOKEN=' "$HOSTING/.env"; then
      sed -i '' "s|^TRIGGER_WORKER_TOKEN=.*|TRIGGER_WORKER_TOKEN=$TOKEN|" "$HOSTING/.env"
    else
      echo "TRIGGER_WORKER_TOKEN=$TOKEN" >> "$HOSTING/.env"
    fi
    echo "==> Worker token stored; restarting worker…"
    (cd "$HOSTING" && docker compose -f webapp/docker-compose.yml -f worker/docker-compose.yml -f "$ROOT/scripts/trigger-port-overrides.yml" up -d)
    ;;
  down)
    (cd "$HOSTING" && docker compose -f webapp/docker-compose.yml -f worker/docker-compose.yml -f "$ROOT/scripts/trigger-port-overrides.yml" down)
    ;;
  *)
    echo "usage: $0 {up|logs|token|down}"
    exit 1
    ;;
esac
