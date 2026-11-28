#!/usr/bin/env bash
# End-to-end smoke test against a LIVE claudeHQ deployment (hub + devbox agent).
# Run manually; not part of CI. Needs: curl, jq. Optional: websocat.
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: scripts/smoke-devbox.sh [--help]

Smoke test: login, machine online, start/attach/stop an agent-view session,
approval round-trip (no Claude involved), logout. Exits non-zero on first failure.

Environment:
  CHQ_URL              hub base URL, e.g. https://claudehq.<tailnet>.ts.net or http://10.10.50.220:7700 (required)
  CHQ_DASHBOARD_TOKEN  dashboard login token (required)
  CHQ_HOOK_TOKEN       hook token for the approval round-trip (required)
  CHQ_SMOKE_CWD        absolute scratch repo dir on the devbox, inside the agent's project root (required)
  CHQ_MACHINE          machine id (default: devbox)

Tokens are never printed and are not passed on argv.
USAGE
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  "") ;;
  *) usage >&2; exit 2 ;;
esac

for bin in curl jq; do
  command -v "$bin" >/dev/null || { echo "FAIL missing dependency: $bin" >&2; exit 2; }
done
: "${CHQ_URL:?CHQ_URL is required}"
: "${CHQ_DASHBOARD_TOKEN:?CHQ_DASHBOARD_TOKEN is required}"
: "${CHQ_HOOK_TOKEN:?CHQ_HOOK_TOKEN is required}"
: "${CHQ_SMOKE_CWD:?CHQ_SMOKE_CWD is required}"
CHQ_MACHINE="${CHQ_MACHINE:-devbox}"
CHQ_URL="${CHQ_URL%/}"
export CHQ_DASHBOARD_TOKEN CHQ_SMOKE_CWD CHQ_MACHINE

TMP="$(mktemp -d)"
JAR="$TMP/jar"
BODY="$TMP/body"
HOOK_OUT="$TMP/hook-out"
HOOK_HDRS="$TMP/hook-hdrs"
SID=""
HOOK_PID=""
STOPPED=0

cleanup() {
  local rc=$?
  [ -n "$HOOK_PID" ] && kill "$HOOK_PID" 2>/dev/null || true
  # Best-effort: do not leave the smoke session running after a failure.
  if [ -n "$SID" ] && [ "$STOPPED" -eq 0 ]; then
    curl -s -o /dev/null -m 10 -X POST -b "$JAR" "$CHQ_URL/api/sessions/$SID/stop" || true
  fi
  rm -rf "$TMP"
  exit "$rc"
}
trap cleanup EXIT

pass() { echo "PASS $*"; }
warn() { echo "WARN $*"; }
skip() { echo "SKIP $*"; }
fail() { echo "FAIL $*" >&2; [ -s "$BODY" ] && echo "     body: $(head -c 300 "$BODY")" >&2; exit 1; }

# call METHOD PATH [-]   ("-" forwards stdin as the JSON body). Sets $CODE; response in $BODY.
call() {
  local method="$1" path="$2" args=(-X "$1")
  [ "${3:-}" = "-" ] && args+=(-H 'Content-Type: application/json' --data-binary @-)
  : >"$BODY"
  CODE="$(curl -sS -m 30 -o "$BODY" -w '%{http_code}' -b "$JAR" -c "$JAR" "${args[@]}" "$CHQ_URL$path")" \
    || fail "$method $path: curl error (hub unreachable?)"
}

# 1. unauthenticated request is rejected
call GET /api/sessions
[ "$CODE" = 401 ] && pass "1 unauthenticated /api/sessions -> 401" || fail "1 expected 401, got $CODE"

# 2. login + me
call POST /api/auth/login - <<<"$(jq -n '{token: $ENV.CHQ_DASHBOARD_TOKEN}')"
[ "$CODE" = 200 ] || fail "2 login expected 200, got $CODE"
grep -q 'chq_session' "$JAR" || fail "2 login: no chq_session cookie in jar"
call GET /api/auth/me
[ "$CODE" = 200 ] && pass "2 login + /api/auth/me" || fail "2 /api/auth/me expected 200, got $CODE"

# 3. machine online
call GET /api/machines
[ "$CODE" = 200 ] || fail "3 /api/machines expected 200, got $CODE"
MSTATUS="$(jq -r --arg m "$CHQ_MACHINE" '[.[] | select(.id == $m)][0].status // "missing"' "$BODY")"
[ "$MSTATUS" = online ] && pass "3 machine $CHQ_MACHINE online" || fail "3 machine $CHQ_MACHINE status=$MSTATUS (want online)"

# 4. features
call GET /api/features
[ "$CODE" = 200 ] || fail "4 /api/features expected 200, got $CODE"
if [ "$(jq -r '.containers' "$BODY")" = true ]; then
  warn "4 features.containers=true (expected false on Unraid deploy)"
else
  pass "4 features.containers=false"
fi

# 5. start agent-view session
call POST "/api/machines/$CHQ_MACHINE/bg-sessions" - <<<"$(jq -n '{cwd: $ENV.CHQ_SMOKE_CWD, prompt: "Reply with the single word PONG and stop. Do not use any tools."}')"
case "$CODE" in
  201)
    SID="$(jq -r '.sessionId // empty' "$BODY")"
    [ -n "$SID" ] || fail "5 201 without sessionId"
    pass "5 bg-session started ($SID)"
    ;;
  202)
    pass "5 bg-session start pending; polling for new agent_view row"
    ;;
  *) fail "5 bg-sessions expected 201/202, got $CODE" ;;
esac

# 6. session appears in list as agent_view
for _ in $(seq 1 60); do
  call GET "/api/sessions?machine=$CHQ_MACHINE"
  if [ -n "$SID" ]; then
    FOUND="$(jq -r --arg id "$SID" '[.[] | select(.id == $id and .source == "agent_view")] | length' "$BODY")"
  else
    FOUND="$(jq -r --arg c "$CHQ_SMOKE_CWD" '[.[] | select(.source == "agent_view" and .cwd == $c and .status == "running")] | length' "$BODY")"
  fi
  [ "$FOUND" -gt 0 ] && break
  sleep 1
done
[ "${FOUND:-0}" -gt 0 ] || fail "6 session not listed as agent_view within 60s"
if [ -z "$SID" ]; then
  SID="$(jq -r --arg c "$CHQ_SMOKE_CWD" '[.[] | select(.source == "agent_view" and .cwd == $c and .status == "running")][0].id' "$BODY")"
fi
pass "6 session $SID listed with source=agent_view"

# 7. attach
call POST "/api/sessions/$SID/attach" - <<<'{}'
[ "$CODE" = 202 ] && pass "7 attach -> 202" || fail "7 attach expected 202, got $CODE"
if command -v websocat >/dev/null; then
  WS_URL="${CHQ_URL/#http/ws}/ws/dashboard"
  printf 'Cookie: %s\n' "chq_session=$(awk '$6=="chq_session"{print $7}' "$JAR" | tail -1)" >"$TMP/ws-hdr"
  if timeout 20 websocat -H "$(cat "$TMP/ws-hdr")" "$WS_URL" 2>/dev/null \
      | grep -m1 -E "\"session:output\".*$SID|$SID.*\"session:output\"" >/dev/null; then
    pass "7 live session:output received"
  else
    fail "7 no session:output for $SID within 20s"
  fi
else
  skip "7 live-output check (websocat not installed)"
fi

# 8. approval round-trip without Claude
HOOK_SID="$(uuidgen 2>/dev/null || cat /proc/sys/kernel/random/uuid)"
{ printf 'x-hook-token: %s\n' "$CHQ_HOOK_TOKEN"; printf 'x-chq-machine: %s\n' "$CHQ_MACHINE"; } >"$HOOK_HDRS"
jq -n --arg sid "$HOOK_SID" \
  '{session_id: $sid, hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: {command: "echo smoke"}, cwd: $ENV.CHQ_SMOKE_CWD}' \
  | curl -sS -m 60 -o "$HOOK_OUT" -X POST -H 'Content-Type: application/json' -H "@$HOOK_HDRS" \
      --data-binary @- "$CHQ_URL/hooks/permission-request" &
HOOK_PID=$!
APPROVAL_ID=""
for _ in $(seq 1 20); do
  call GET "/api/approvals?status=pending&sessionId=$HOOK_SID"
  APPROVAL_ID="$(jq -r '.[0].id // empty' "$BODY" 2>/dev/null || true)"
  [ -n "$APPROVAL_ID" ] && break
  kill -0 "$HOOK_PID" 2>/dev/null || break   # hook already returned (policy auto-decision)
  sleep 1
done
NOTE=""
if [ -n "$APPROVAL_ID" ]; then
  call POST "/api/approvals/$APPROVAL_ID/respond" - <<<'{"decision":"approve"}'
  [ "$CODE" = 200 ] || fail "8 respond expected 200, got $CODE"
else
  NOTE=" (no pending approval: policy auto-decided)"
fi
wait "$HOOK_PID" || fail "8 hook request failed"
HOOK_PID=""
BEHAVIOR="$(jq -r '.hookSpecificOutput.decision.behavior // "none"' "$HOOK_OUT" 2>/dev/null || echo invalid)"
[ "$BEHAVIOR" = allow ] && pass "8 approval round-trip -> allow$NOTE" \
  || fail "8 hook decision.behavior=$BEHAVIOR (want allow)"

# 9. stop
call POST "/api/sessions/$SID/stop"
[ "$CODE" = 202 ] || fail "9 stop expected 202, got $CODE"
STOPPED=1
STATUS=""
for _ in $(seq 1 30); do
  call GET "/api/sessions/$SID"
  STATUS="$(jq -r '.status // empty' "$BODY" 2>/dev/null || true)"
  [ "$CODE" = 404 ] && STATUS=gone
  case "$STATUS" in completed|gone) break ;; esac
  sleep 1
done
case "$STATUS" in
  completed|gone) pass "9 stop -> status=$STATUS" ;;
  *) fail "9 session status=$STATUS after 30s (want completed)" ;;
esac

# 10. logout
call POST /api/auth/logout
[ "$CODE" = 200 ] || fail "10 logout expected 200, got $CODE"
rm -f "$JAR"
call GET /api/sessions
[ "$CODE" = 401 ] && pass "10 logout -> /api/sessions 401" || fail "10 expected 401 after logout, got $CODE"

echo "ALL PASS"
