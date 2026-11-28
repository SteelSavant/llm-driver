# asyncRewake reply-path spike

Rerun for `docs/_research/2026-11-28_asyncrewake-reply-spike.md`. Throwaway only: project-local settings, never `~/.claude/settings.json`.

1. `mkdir -p ~/Projects/chq-spike/.claude && git -C ~/Projects/chq-spike init -q`
2. Copy `await-reply.sh` to `~/Projects/chq-spike/` and `chmod +x` it.
3. Write `~/Projects/chq-spike/.claude/settings.json`:
   ```json
   {"hooks":{"Stop":[{"hooks":[{"type":"command","command":"SPIKE_DIR=$HOME/Projects/chq-spike WAITER_TAG=stopA WAIT_SECS=700 $HOME/Projects/chq-spike/await-reply.sh","asyncRewake":true,"timeout":900}]}]}}
   ```
   (`Notification` can be registered the same way.)
4. `tmux new-session -d -s chq-spike -c ~/Projects/chq-spike claude`; accept the trust prompt (`tmux send-keys -t chq-spike Down Enter`).
5. Send `Reply with the single word READY and stop.` and wait for the turn to end (the Stop hook starts a waiter, see `hook.log`).
6. Deliver a reply: `echo "Operator reply: answer PONG and stop." > ~/Projects/chq-spike/reply` (or `reply-<session_id>`). The waiter claims it with `mv`, prints it to stderr, exits 2; the idle session wakes.
7. Variants: type a prompt while a waiter is running (cancellation), `/clear`, `/compact`, lower `timeout` below `WAIT_SECS` (SIGTERM is logged), `pgrep -af await-reply` (stacking).
8. Inspect what the model saw: the session JSONL under `~/.claude/projects/-home-<user>-Projects-chq-spike/`, `api-request-blob` entries.
9. Cleanup: `tmux kill-session -t chq-spike; pkill -f chq-spike/await-reply.sh; rm -rf ~/Projects/chq-spike`.
