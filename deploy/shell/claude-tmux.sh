# Opt-in `claude` wrapper (bash and zsh): start interactive Claude Code inside the claudeHQ tmux
# server (`tmux -L chq`) so the agent can discover the pane and the dashboard can attach to it.
# Sourced from ~/.bashrc / ~/.zshrc by `install-agent.sh --shell-wrapper`, so: no `set -e`, no `exit`.
#
# Notes:
#  - `-f` only applies when the chq tmux server starts; the agent's rehost path loads the same conf.
#  - `command claude ...` bypasses this function, as does CHQ_CLAUDE_NO_TMUX=1.
#  - CHQ_CLAUDE_FORCE_TTY=1 is a TEST-ONLY hook (scripts/test-claude-tmux.sh): it skips the
#    interactive-shell and tty checks, which cannot be satisfied inside a non-interactive test run.

claude() {
  local passthrough=0 conf

  # Already inside tmux, escape hatch set, or tmux not installed.
  if [ -n "${TMUX:-}" ] || [ "${CHQ_CLAUDE_NO_TMUX:-}" = 1 ] || ! command -v tmux >/dev/null 2>&1; then
    passthrough=1
  # IDE-embedded terminals manage their own session.
  elif [ "${TERM_PROGRAM:-}" = vscode ] || [ "${TERMINAL_EMULATOR:-}" = JetBrains-JediTerm ] || [ -n "${INSIDE_EMACS:-}" ]; then
    passthrough=1
  # Needs an interactive shell with a terminal on both stdin and stdout (skipped by the test hook).
  elif [ "${CHQ_CLAUDE_FORCE_TTY:-}" != 1 ] && { [[ $- != *i* ]] || [ ! -t 0 ] || [ ! -t 1 ]; }; then
    passthrough=1
  else
    # Non-interactive subcommands and flags never need a terminal multiplexer.
    case "${1:-}" in
      agents|attach|daemon|stop|mcp|config|update|doctor|install|setup-token|migrate-installer)
        passthrough=1 ;;
    esac
    # Print/version/help flags may follow other options (`claude --model x -p "q"`); a tmux
    # session would close as soon as the command finished and take its output with it.
    local arg
    for arg in "$@"; do
      case "$arg" in
        -p|--print|--version|-v|-h|--help) passthrough=1; break ;;
        --) break ;;
      esac
    done
  fi

  if [ "$passthrough" -eq 1 ]; then
    command claude "$@"
    return
  fi

  conf="${CHQ_TMUX_CONF:-$HOME/.local/share/claudehq/deploy/tmux/chq.conf}"
  # Attached (no -d) so the user's terminal shows the session; argv is passed through unquoted-safe.
  if [ -f "$conf" ]; then
    tmux -L chq -f "$conf" new-session -s "claude-$(date +%s)-$$" -c "$PWD" -- claude "$@"
  else
    tmux -L chq new-session -s "claude-$(date +%s)-$$" -c "$PWD" -- claude "$@"
  fi
}
