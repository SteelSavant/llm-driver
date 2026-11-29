#!/usr/bin/env bash
# Tests deploy/shell/claude-tmux.sh with stub tmux/claude on PATH. One line per case; non-zero on failure.
# Uses the test-only CHQ_CLAUDE_FORCE_TTY=1 hook because this run has no tty.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WRAPPER="$ROOT/deploy/shell/claude-tmux.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"
LOG="$TMP/log"

# Stubs log "<name>" then one argv entry per line, then "--END--".
for name in tmux claude; do
  cat > "$TMP/bin/$name" <<STUB
#!/usr/bin/env bash
{ echo "$name"; printf '%s\n' "\$@"; echo "--END--"; } >> "$LOG"
STUB
  chmod +x "$TMP/bin/$name"
done

fail=0
# run <env assignments...> -- <claude args...>; env is scrubbed of IDE/tmux markers first.
run() {
  : > "$LOG"
  local envs=() 
  while [ "$1" != "--" ]; do envs+=("$1"); shift; done
  shift
  env -u TMUX -u TERM_PROGRAM -u TERMINAL_EMULATOR -u INSIDE_EMACS -u CHQ_CLAUDE_NO_TMUX \
    PATH="$TMP/bin:$PATH" CHQ_TMUX_CONF="$TMP/chq.conf" "${envs[@]}" \
    bash -c '. "$1"; shift; claude "$@"' _ "$WRAPPER" "$@"
}
check() { # name, condition result
  if [ "$2" -eq 0 ]; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi
}
first() { head -n1 "$LOG"; }
has() { grep -qxF -- "$1" "$LOG"; }

: > "$TMP/chq.conf"

run CHQ_CLAUDE_FORCE_TTY=1 -- ; [ "$(first)" = tmux ] && has -L && has chq && has new-session && has -c && has "$PWD" && has "$TMP/chq.conf"
check "plain claude in tty -> tmux -L chq new-session -c" $?

run CHQ_CLAUDE_FORCE_TTY=1 -- "arg with spaces" b ; has "arg with spaces" && has b
check "argv with spaces preserved through tmux" $?

run CHQ_CLAUDE_FORCE_TTY=1 TMUX=/tmp/x,1,0 -- ; [ "$(first)" = claude ]
check "\$TMUX set -> claude direct" $?

for a in -p --print agents attach daemon stop mcp config --version -v -h --help update doctor install setup-token migrate-installer; do
  run CHQ_CLAUDE_FORCE_TTY=1 -- "$a" x ; [ "$(first)" = claude ] && has "$a"
  check "$a -> claude direct" $?
done

run CHQ_CLAUDE_FORCE_TTY=1 -- --model opus -p "q" ; [ "$(first)" = claude ]
check "-p after other options -> claude direct" $?
run CHQ_CLAUDE_FORCE_TTY=1 TERM_PROGRAM=vscode -- ; [ "$(first)" = claude ]
check "TERM_PROGRAM=vscode -> claude direct" $?
run CHQ_CLAUDE_FORCE_TTY=1 TERMINAL_EMULATOR=JetBrains-JediTerm -- ; [ "$(first)" = claude ]
check "JetBrains terminal -> claude direct" $?
run CHQ_CLAUDE_FORCE_TTY=1 INSIDE_EMACS=1 -- ; [ "$(first)" = claude ]
check "INSIDE_EMACS -> claude direct" $?
run CHQ_CLAUDE_FORCE_TTY=1 CHQ_CLAUDE_NO_TMUX=1 -- ; [ "$(first)" = claude ]
check "CHQ_CLAUDE_NO_TMUX=1 -> claude direct" $?

# Without the hook this run is non-interactive with no tty, so the guard must pass through.
run X=1 -- ; [ "$(first)" = claude ]
check "non-interactive/no tty -> claude direct" $?

# No tmux on PATH: PATH holds only the claude stub (bash is invoked by absolute path).
mkdir -p "$TMP/bin2"; cp "$TMP/bin/claude" "$TMP/bin2/claude"
: > "$LOG"
BASH_ABS="$(type -P bash)"; ln -s "$BASH_ABS" "$TMP/bin2/bash" # stub shebang needs bash on PATH
env -u TMUX -u TERM_PROGRAM PATH="$TMP/bin2" CHQ_CLAUDE_FORCE_TTY=1 "$BASH_ABS" -c '. "$1"; claude' _ "$WRAPPER"
[ "$(first)" = claude ]; check "tmux missing -> claude direct" $?

bash -n "$ROOT/scripts/install-agent.sh"; check "bash -n install-agent.sh" $?
bash -n "$WRAPPER"; check "bash -n claude-tmux.sh" $?
if command -v zsh >/dev/null 2>&1; then zsh -n "$WRAPPER"; check "zsh -n claude-tmux.sh" $?; fi

exit "$fail"
