#!/bin/bash
# Post-edit linting: run ESLint --fix on edited TypeScript/Vue files
# Reads the hook JSON from stdin (tool_input.file_path). Remaining lint
# errors (eslint exit 1) go to stderr with exit 2, so Claude sees them.
# Tooling crashes (any other eslint exit) exit 0.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

if [ -z "$FILE_PATH" ]; then
  exit 0
fi

ESLINT="$ROOT/node_modules/.bin/eslint"
[ -x "$ESLINT" ] || exit 0

case "$FILE_PATH" in
  *.ts|*.tsx|*.vue)
    cd "$ROOT" || exit 0
    OUTPUT=$("$ESLINT" --fix --no-warn-ignored "$FILE_PATH" 2>&1)
    if [ $? -eq 1 ]; then
      echo "$OUTPUT" >&2
      exit 2
    fi
    ;;
esac

exit 0
