#!/bin/bash
# Pre-edit guard: block modifications to protected files
# Reads the hook JSON from stdin (tool_input.file_path). Exits 2 with a
# message on stderr for a protected file, so Claude sees why; otherwise 0.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

if [ -z "$FILE_PATH" ]; then
  exit 0
fi

PROTECTED_FILES=(
  "pnpm-lock.yaml"
  "pnpm-workspace.yaml"
  "turbo.json"
  ".claude/settings.json"
)

BASENAME=$(basename "$FILE_PATH")

for protected in "${PROTECTED_FILES[@]}"; do
  if [ "$BASENAME" = "$protected" ]; then
    echo "BLOCKED: $BASENAME is a protected file. Modify manually if needed." >&2
    exit 2
  fi
  # Support path-suffix matching for entries with directory components
  if [[ "$protected" == */* ]] && [[ "$FILE_PATH" == *"$protected" ]]; then
    echo "BLOCKED: $protected is a protected file. Modify manually if needed." >&2
    exit 2
  fi
done

exit 0
