#!/bin/bash
# Post-edit formatting: run Prettier on edited files
# Reads the hook JSON from stdin (tool_input.file_path). Always exits 0:
# a Prettier failure must not block.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

if [ -z "$FILE_PATH" ]; then
  exit 0
fi

PRETTIER="$ROOT/node_modules/.bin/prettier"
[ -x "$PRETTIER" ] || exit 0

# Only format supported file types
case "$FILE_PATH" in
  *.ts|*.tsx|*.vue|*.json|*.css|*.html)
    "$PRETTIER" --write "$FILE_PATH" >/dev/null 2>&1 || true
    ;;
esac

exit 0
