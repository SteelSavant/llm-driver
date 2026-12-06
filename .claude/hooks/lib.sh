#!/bin/bash
# Shared by the hooks: reads the hook JSON payload from stdin and sets
#   FILE_PATH  tool_input.file_path (empty on empty/invalid input)
#   ROOT       repo root
# Parses with node because jq isn't guaranteed to be installed.

ROOT="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
PAYLOAD=$(cat)
FILE_PATH=$(printf '%s' "$PAYLOAD" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const v=JSON.parse(s)?.tool_input?.file_path;if(typeof v==="string")process.stdout.write(v)}catch{}})' 2>/dev/null)
