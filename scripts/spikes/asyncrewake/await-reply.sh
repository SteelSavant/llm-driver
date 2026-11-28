#!/usr/bin/env bash
# asyncRewake spike waiter. Registered as a command hook with asyncRewake:true.
# Blocks until $SPIKE_DIR/reply (or reply-<session_id>) appears, claims it atomically
# (mv), prints the text to stderr and exits 2 so Claude Code wakes the session.
# Exits 0 silently on its own deadline (WAIT_SECS) so timeout behaviour can be measured.
# Every lifecycle step is appended to $SPIKE_DIR/hook.log.
set -u
SPIKE_DIR="${SPIKE_DIR:-$HOME/Projects/chq-spike}"
WAIT_SECS="${WAIT_SECS:-600}"
TAG="${WAITER_TAG:-w}"
payload="$(cat)"
sid="$(printf '%s' "$payload" | sed -n 's/.*"session_id" *: *"\([^"]*\)".*/\1/p' | head -1)"
evt="$(printf '%s' "$payload" | sed -n 's/.*"hook_event_name" *: *"\([^"]*\)".*/\1/p' | head -1)"
log() { printf '%s pid=%s tag=%s evt=%s sid=%s %s\n' "$(date +%T)" "$$" "$TAG" "$evt" "${sid:0:8}" "$*" >> "$SPIKE_DIR/hook.log"; }
trap 'log "SIGTERM (killed by claude)"; exit 143' TERM
trap 'log "SIGINT"; exit 130' INT
log "start wait=${WAIT_SECS}s"
end=$((SECONDS + WAIT_SECS))
while [ "$SECONDS" -lt "$end" ]; do
  for f in "$SPIKE_DIR/reply-$sid" "$SPIKE_DIR/reply"; do
    if [ -f "$f" ] && mv "$f" "$f.claimed.$$" 2>/dev/null; then
      text="$(cat "$f.claimed.$$")"
      log "claimed $(basename "$f") -> exit 2"
      printf '%s\n' "$text" >&2
      exit 2
    fi
  done
  sleep 1 &
  wait $!
done
log "deadline reached, exit 0"
exit 0
