#!/usr/bin/env python3
"""Commit gate for llm-driver.

Usage (from the repo root):
  python scripts/check.py           install, format, types, lint, test, build
  python scripts/check.py --fix     run Prettier and `eslint --fix` on the changed files first

The gate prints one `STEP <name>: PASS|FAIL|SKIP` line per step and ends with
`CHECK: PASS` or `CHECK: FAIL`. A failing step also prints the tail of its output.

Formatting is checked only on the files that differ from HEAD (plus untracked
files). The code inherited from claudeHQ isn't Prettier-clean, and reformatting
it would make every merge from upstream conflict.

Standard library only; runs on Python 3.8+.
"""

import argparse
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TAIL_LINES = 40
FORMAT_EXTS = {".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".vue", ".json", ".css", ".html"}
LINT_EXTS = {".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".vue"}
NEVER_FORMAT = {"pnpm-lock.yaml"}


def tool(name):
    path = shutil.which(name)
    if not path:
        sys.exit("error: `%s` not found on PATH (is mise activated?)" % name)
    return path


def run(cmd):
    """Run cmd from the repo root. Returns (exit code, output)."""
    proc = subprocess.run(cmd, cwd=str(ROOT), stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT,
                          encoding="utf-8", errors="replace")
    return proc.returncode, proc.stdout


def tail(text, n=TAIL_LINES):
    return "\n".join(text.rstrip().splitlines()[-n:])


def changed_files():
    """Files that differ from HEAD, plus untracked files git doesn't ignore."""
    names = set()
    for cmd in (["git", "diff", "--name-only", "HEAD"],
                ["git", "ls-files", "--others", "--exclude-standard"]):
        code, out = run(cmd)
        if code != 0:
            sys.exit("error: `%s` failed:\n%s" % (" ".join(cmd), tail(out)))
        names.update(line.strip() for line in out.splitlines() if line.strip())
    return sorted(n for n in names
                  if (ROOT / n).is_file() and Path(n).name not in NEVER_FORMAT)


def with_ext(files, exts):
    return [f for f in files if Path(f).suffix in exts]


def test_count(output):
    plain = re.sub(r"\x1b\[[0-9;]*m", "", output)
    m = re.findall(r"Tests\s+(\d+) passed", plain)
    return int(m[-1]) if m else 0


def gate(fix):
    pnpm = tool("pnpm")
    node = tool("node")
    results = []

    def step(name, cmd, detail=None):
        code, out = run(cmd)
        ok = code == 0
        extra = " (%s)" % detail(out) if detail and ok else ""
        print("STEP %s: %s%s" % (name, "PASS" if ok else "FAIL", extra), flush=True)
        if not ok:
            print(tail(out))
        results.append(ok)

    step("toolchain", [node, "--version"],
         lambda out: "node %s, pnpm %s" % (out.strip(), run([pnpm, "--version"])[1].strip()))
    step("install", [pnpm, "install", "--frozen-lockfile", "--prefer-offline"])

    files = changed_files()
    fmt_files = with_ext(files, FORMAT_EXTS)
    lint_files = with_ext(files, LINT_EXTS)
    if fix:
        if fmt_files:
            code, out = run([pnpm, "exec", "prettier", "--write", "--ignore-unknown"] + fmt_files)
            if code != 0:
                print(tail(out))
        if lint_files:
            code, out = run([pnpm, "exec", "eslint", "--fix", "--no-warn-ignored"] + lint_files)
            if code != 0:
                print(tail(out))
    if fmt_files:
        step("format", [pnpm, "exec", "prettier", "--check", "--ignore-unknown"] + fmt_files,
             lambda out: "%d changed files" % len(fmt_files))
    else:
        print("STEP format: SKIP (no changed files to format)", flush=True)

    step("types", [pnpm, "type-check"])
    step("lint", [pnpm, "lint"])
    step("test", [pnpm, "test"], lambda out: "%d tests" % test_count(out))
    step("build", [pnpm, "build"])

    passed = all(results)
    print("CHECK: %s" % ("PASS" if passed else "FAIL"))
    return 0 if passed else 1


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--fix", action="store_true",
                        help="run Prettier and eslint --fix on the changed files before checking")
    args = parser.parse_args()
    os.chdir(str(ROOT))
    return gate(args.fix)


if __name__ == "__main__":
    sys.exit(main())
