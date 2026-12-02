#!/usr/bin/env bash
# Runs ON THE SERVER, piped over SSH by .github/workflows/deploy.yml after the new code
# has been unpacked into $NEW. It swaps the release in, rebuilds the containers, waits
# for the health check, and rolls back to the previous release if anything fails.
#
# Server-only files (.env and the catalog CSVs) are carried over from the current
# release, so they never need to be in git.
set -euo pipefail

APP=/opt/sales-agent
NEW=/opt/sales-agent.new
PREV=/opt/sales-agent.prev
PROJECT=sales-agent

log() { echo "==> $*"; }
fail() { echo "::error::$*"; exit 1; }

[ -d "$NEW" ] || fail "No release found in $NEW (upload step failed?)"
[ -f "$APP/.env" ] || fail "$APP/.env is missing; create it on the server first (see .env.example)"

# ---- Carry over server-only files -------------------------------------------
cp -p "$APP/.env" "$NEW/.env"
for f in "$APP"/*_rows.csv; do
  [ -e "$f" ] || continue
  [ -e "$NEW/$(basename "$f")" ] || cp -p "$f" "$NEW/"
done
ls "$NEW"/products_rows.csv >/dev/null 2>&1 || fail "No catalog CSVs in the release or on the server"

# ---- Safety check: never shadow another project's hostnames ----------------
# The app container joins the reverse proxy's Docker network. Compose registers every
# service name as a hostname there, so a service named like an existing one (e.g. "app")
# would steal that project's traffic. Refuse to deploy if that would happen.
PROXY_NETWORK=$(grep -E '^PROXY_NETWORK=' "$NEW/.env" | tail -1 | cut -d= -f2- || true)
if [ -n "$PROXY_NETWORK" ] && docker network inspect "$PROXY_NETWORK" >/dev/null 2>&1; then
  taken=$(
    for c in $(docker network inspect "$PROXY_NETWORK" -f '{{range .Containers}}{{.Name}} {{end}}'); do
      if [[ "$c" == "$PROJECT"-* ]]; then continue; fi
      echo "$c"
      docker inspect "$c" -f "{{with index .NetworkSettings.Networks \"$PROXY_NETWORK\"}}{{join .Aliases \" \"}}{{end}}"
    done | tr ' ' '\n' | sed '/^$/d' | sort -u
  )
  for service in $(cd "$NEW" && docker compose -p "$PROJECT" config --services); do
    if grep -qxF "$service" <<<"$taken"; then
      rm -rf "$NEW"
      fail "Service '$service' would clash with an existing hostname on $PROXY_NETWORK. Rename it in docker-compose.yml. Nothing was changed."
    fi
  done
  log "Hostname check passed on $PROXY_NETWORK"
fi

# ---- Swap releases ------------------------------------------------------------
cd /
rm -rf "$PREV"
mv "$APP" "$PREV"
mv "$NEW" "$APP"
log "Release swapped in (previous kept in $PREV)"

PORT=$(grep -E '^APP_PORT=' "$APP/.env" | tail -1 | cut -d= -f2- || true)
PORT=${PORT:-3001}

healthy() {
  for _ in $(seq 1 45); do
    curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null && return 0
    sleep 2
  done
  return 1
}

rollback() {
  echo "::error::Deploy failed, rolling back to the previous release"
  cd /
  rm -rf /opt/sales-agent.failed
  mv "$APP" /opt/sales-agent.failed
  mv "$PREV" "$APP"
  cd "$APP"
  docker compose -p "$PROJECT" up -d --build --remove-orphans
  if healthy; then echo "Rolled back; the previous release is running. Failed release kept in /opt/sales-agent.failed"; fi
  docker compose -p "$PROJECT" logs --tail 40 pawfect-chat || true
  exit 1
}

cd "$APP"
log "Building and starting containers"
docker compose -p "$PROJECT" up -d --build --remove-orphans || rollback
healthy || rollback
log "Healthy on 127.0.0.1:$PORT"

# Remove this project's old dangling images left behind by rebuilds (other projects untouched).
docker image prune -f --filter "label=com.docker.compose.project=$PROJECT" >/dev/null || true

docker compose -p "$PROJECT" ps --format '{{.Name}}\t{{.Status}}'
log "Deployed $(cat "$APP/.release" 2>/dev/null || echo 'unknown commit')"
