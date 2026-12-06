#!/usr/bin/env python3
"""Plan work on a ticket track.

Reads the ticket tables in tickets/*/README.md and the track tables in
tickets/README.md. Standard library only; runs on Python 3.8+.

Commands:
  tracks          every track, with progress and whether it passes the filters
  pick            the best track that passes the filters and has unfinished work
  plan TRACK      ordered work list for TRACK, prerequisites first
  next TRACK      the next ticket to work on for TRACK
  check           ticket files whose Status/Prerequisites disagree with README rows,
                  prerequisite cycles, track tickets that don't need the one before
                  them, and open tickets mentioned in a ticket's body
                  that are neither its prerequisites nor listed under "## Related"

TRACK is a track key ("2b"), a track name ("Model"), or a ticket ID on it.

Steering filters (for tracks, pick and plan; all repeatable, none by default):
  --exclude PATTERN   drop tracks that need a matching ticket, directly or transitively
  --include PATTERN   keep only tracks with a matching ticket of their own
  --ready             keep only tracks with no unfinished work outside the track

PATTERN is a ticket ID (DRV-004), an ID prefix ending in "-" (OPS-), or a
category folder name (dashboard). A pattern that matches no ticket is an error.
"""

import argparse
import json
import re
import sys
from pathlib import Path

ID_RE = re.compile(r"\b([A-Z]+-\d{3})\b")
LINK_RE = re.compile(r"\[([A-Z]+-\d{3})\]\(([^)]+)\)")
TRACK_RE = re.compile(r"^(\d+)([a-z]?)\.\s+(.+)$")
CLOSED = {"Done", "Won't Do"}


def find_root(start):
    for path in [start] + list(start.parents):
        if (path / "tickets" / "README.md").is_file():
            return path
    sys.exit("error: no tickets/README.md found above " + str(start))


def cells(line):
    line = line.strip()
    if not (line.startswith("|") and line.endswith("|")):
        return None
    return [c.strip() for c in line[1:-1].split("|")]


def load_tickets(root):
    tickets = {}
    for readme in sorted((root / "tickets").glob("*/README.md")):
        for line in readme.read_text(encoding="utf-8").splitlines():
            row = cells(line)
            if not row or len(row) < 4:
                continue
            m = LINK_RE.match(row[0])
            if not m:
                continue
            tid, rel = m.groups()
            tickets[tid] = {
                "id": tid,
                "category": readme.parent.name,
                "file": (readme.parent / rel).relative_to(root).as_posix(),
                "description": row[1],
                "status": row[2],
                "prereqs": ID_RE.findall(row[3]),
            }
    return tickets


def load_tracks(root):
    tracks = []
    text = (root / "tickets" / "README.md").read_text(encoding="utf-8")
    for line in text.splitlines():
        row = cells(line)
        if not row or len(row) < 2:
            continue
        m = TRACK_RE.match(row[0])
        if not m:
            continue
        ids = [tid for tid, _ in LINK_RE.findall(row[1])]
        if ids:
            tracks.append({
                "key": m.group(1) + m.group(2),
                "sort": (int(m.group(1)), m.group(2)),
                "name": m.group(3),
                "tickets": ids,
            })
    tracks.sort(key=lambda t: t["sort"])
    return tracks


class Board:
    def __init__(self, root):
        self.root = root
        self.tickets = load_tickets(root)
        self.tracks = load_tracks(root)
        self.track_of = {}
        for track in self.tracks:
            for tid in track["tickets"]:
                self.track_of[tid] = track["key"]
        missing = sorted({p for t in self.tickets.values() for p in t["prereqs"]
                          if p not in self.tickets}
                         | {tid for t in self.tracks for tid in t["tickets"]
                            if tid not in self.tickets})
        if missing:
            sys.exit("error: referenced but not in any category README: " + ", ".join(missing))

    def resolve_track(self, name):
        needle = name.strip().lower()
        for track in self.tracks:
            if needle in (track["key"].lower(), track["name"].lower()):
                return track
        tid = name.strip().upper()
        if tid in self.track_of:
            key = self.track_of[tid]
            return next(t for t in self.tracks if t["key"] == key)
        sys.exit("error: no track matches %r. Run `tracks` to list them." % name)

    def matches(self, tid, pattern):
        p = pattern.strip()
        up = p.upper()
        return (tid == up
                or (up.endswith("-") and tid.startswith(up))
                or self.tickets[tid]["category"] == p.lower())

    def check_patterns(self, patterns):
        for p in patterns:
            if not any(self.matches(tid, p) for tid in self.tickets):
                sys.exit("error: pattern %r matches no ticket ID, ID prefix or category" % p)

    def ancestors(self, tid):
        """Every ticket tid needs, directly or transitively."""
        seen, stack = set(), list(self.tickets[tid]["prereqs"])
        while stack:
            p = stack.pop()
            if p not in seen:
                seen.add(p)
                stack.extend(self.tickets[p]["prereqs"])
        return seen

    def unlisted_mentions(self, tid):
        """Ticket IDs the body mentions that are neither prerequisites nor dependents.

        A ticket that relies on another ticket's work must list it as a prerequisite,
        or the planner treats it as ready too early. Skipped: mentions under
        "## Out of scope"; IDs listed under "## Related", which declares them context,
        not dependencies; tickets that depend on this one (forward references); and
        closed tickets (Done or Won't Do: nothing left to wait for).
        """
        text = (self.root / self.tickets[tid]["file"]).read_text(encoding="utf-8")
        section, mentioned, related = None, set(), set()
        for line in text.splitlines():
            heading = re.match(r"^##\s+(.+?)\s*$", line)
            if heading:
                section = heading.group(1).lower()
            elif section == "related":
                related.update(ID_RE.findall(line))
            elif section not in (None, "out of scope"):
                mentioned.update(ID_RE.findall(line))
        need = self.ancestors(tid)
        return sorted(m for m in mentioned - related
                      if m != tid and m in self.tickets and m not in need
                      and tid not in self.ancestors(m)
                      and self.tickets[m]["status"] not in CLOSED)

    def cycles(self):
        """Tickets that need themselves, directly or transitively."""
        return sorted(tid for tid in self.tickets if tid in self.ancestors(tid))

    def is_gate(self, tid):
        """A gate needs tickets from more than one track."""
        return len({self.track_of.get(p, "?") for p in self.tickets[tid]["prereqs"]}) > 1

    def plan(self, track):
        """Every ticket the track needs, prerequisites before dependents."""
        order, seen = [], set()

        def visit(tid):
            if tid in seen:
                return
            seen.add(tid)
            for p in self.tickets[tid]["prereqs"]:
                visit(p)
            order.append(tid)

        for tid in track["tickets"]:
            visit(tid)
        return order

    def remaining(self, track):
        return [tid for tid in self.plan(track) if self.tickets[tid]["status"] not in CLOSED]

    def filter_reasons(self, track, filters):
        """Why the track fails the steering filters; empty when it passes."""
        reasons = []
        plan = self.plan(track)
        for p in filters.exclude:
            hits = [tid for tid in plan if self.matches(tid, p)]
            if hits:
                reasons.append("needs %s (excluded %s)" % (",".join(hits[:3]), p))
        if filters.include and not any(self.matches(tid, p)
                                       for tid in track["tickets"] for p in filters.include):
            reasons.append("has no ticket matching " + ", ".join(filters.include))
        if filters.ready:
            outside = [tid for tid in self.remaining(track) if tid not in track["tickets"]]
            if outside:
                reasons.append("not ready: needs %s first" % ",".join(outside[:3]))
        return reasons

    def row(self, tid, track):
        t = self.tickets[tid]
        return {
            "id": tid,
            "status": t["status"],
            "gate": self.is_gate(tid),
            "on_track": tid in track["tickets"],
            "track": self.track_of.get(tid, "?"),
            "category": t["category"],
            "description": t["description"],
            "file": t["file"],
            "prereqs": t["prereqs"],
        }

    def track_summary(self, track, filters):
        plan = self.plan(track)
        remaining = self.remaining(track)
        reasons = self.filter_reasons(track, filters)
        return {
            "key": track["key"],
            "name": track["name"],
            "passes": not reasons,
            "filtered_out": reasons,
            "done": len(plan) - len(remaining),
            "total": len(plan),
            "remaining": len(remaining),
            "own_remaining": len([t for t in remaining if t in track["tickets"]]),
            "outside_remaining": len([t for t in remaining if t not in track["tickets"]]),
            "gates_remaining": len([t for t in remaining if self.is_gate(t)]),
            "own_tickets": track["tickets"],
            "categories": sorted({self.tickets[t]["category"] for t in track["tickets"]}),
            "next": remaining[0] if remaining else None,
        }


def cmd_tracks(board, args):
    rows = [board.track_summary(t, args) for t in board.tracks]
    if args.json:
        print(json.dumps(rows, indent=2))
        return 0
    for r in rows:
        verdict = "ok" if r["passes"] else "; ".join(r["filtered_out"])
        print("%-4s %-28s %2d/%-2d done  next: %-12s %s"
              % (r["key"], r["name"], r["done"], r["total"], r["next"] or "complete", verdict))
    return 0


ORDERS = {
    "number": lambda s: 0,
    "fewest": lambda s: s["remaining"],
    "most": lambda s: -s["remaining"],
}


def cmd_pick(board, args):
    candidates = [s for s in (board.track_summary(t, args) for t in board.tracks)
                  if s["passes"] and s["next"]]
    if not candidates:
        print("no track passes the filters and has unfinished work")
        return 1
    best = min(candidates, key=ORDERS[args.by])  # min is stable: ties keep track order
    print(json.dumps(best, indent=2) if args.json else "%s\t%s" % (best["key"], best["name"]))
    return 0


def cmd_plan(board, args):
    track = board.resolve_track(args.track)
    summary = board.track_summary(track, args)
    rows = [board.row(tid, track) for tid in board.plan(track)]
    if args.json:
        print(json.dumps({"track": summary, "plan": rows}, indent=2))
        return 0
    print("Track %s. %s: %d/%d done%s" % (
        summary["key"], summary["name"], summary["done"], summary["total"],
        "" if summary["passes"] else "  (FAILS FILTERS: " + "; ".join(summary["filtered_out"]) + ")"))
    for r in rows:
        marks = []
        if r["gate"]:
            marks.append("GATE")
        if not r["on_track"]:
            marks.append("from track " + r["track"])
        print("  %-12s %-11s %-26s %s" % (
            r["id"], r["status"], ", ".join(marks), r["description"]))
    return 0


def cmd_next(board, args):
    track = board.resolve_track(args.track)
    remaining = board.remaining(track)
    if not remaining:
        print("COMPLETE")
        return 0
    r = board.row(remaining[0], track)
    open_prereqs = [p for p in r["prereqs"] if board.tickets[p]["status"] not in CLOSED]
    if args.json:
        r["open_prereqs"] = open_prereqs
        print(json.dumps(r, indent=2))
    else:
        print("%s\t%s\t%s\tgate=%s" % (r["id"], r["status"], r["file"], "yes" if r["gate"] else "no"))
    if r["status"] == "Blocked" or open_prereqs:
        print("blocked: status %s, open prerequisites: %s"
              % (r["status"], ", ".join(open_prereqs) or "none"), file=sys.stderr)
        return 2
    return 0


def cmd_check(board, args):
    problems = ["%s: prerequisite cycle" % tid for tid in board.cycles()]
    homes = {}
    for track in board.tracks:
        for tid in track["tickets"]:
            homes.setdefault(tid, []).append(track["key"])
    for tid, keys in sorted(homes.items()):
        if len(keys) > 1:
            problems.append("%s: on more than one track (%s)" % (tid, ", ".join(keys)))
    for t in sorted(board.tickets.values(), key=lambda t: t["id"]):
        if t["status"] not in CLOSED and t["id"] not in homes:
            problems.append("%s: open but on no track; add it to one in tickets/README.md"
                            % t["id"])
    for track in board.tracks:
        for before, after in zip(track["tickets"], track["tickets"][1:]):
            if before not in board.tickets[after]["prereqs"]:
                problems.append("track %s: %s follows %s but doesn't list it as a prerequisite"
                                % (track["key"], after, before))
    for t in board.tickets.values():
        text = (board.root / t["file"]).read_text(encoding="utf-8")
        status = re.search(r"^\*\*Status:\*\*\s*(.+?)\s*$", text, re.M)
        prereq = re.search(r"^\*\*Prerequisites:\*\*\s*(.+?)\s*$", text, re.M)
        if not status or status.group(1) != t["status"]:
            problems.append("%s: README status %r, file status %r"
                            % (t["id"], t["status"], status.group(1) if status else None))
        if not prereq or sorted(ID_RE.findall(prereq.group(1))) != sorted(t["prereqs"]):
            problems.append("%s: README prerequisites %s, file prerequisites %s"
                            % (t["id"], t["prereqs"],
                               ID_RE.findall(prereq.group(1)) if prereq else None))
        if t["status"] not in CLOSED:
            unlisted = board.unlisted_mentions(t["id"])
            if unlisted:
                problems.append("%s: mentions %s, which are open and neither prerequisites nor "
                                "dependents. List each one this ticket needs as a prerequisite; "
                                "list the rest under '## Related' with why they aren't needed"
                                % (t["id"], ", ".join(unlisted)))
    for p in problems:
        print(p)
    if not problems:
        print("ok")
    return 1 if problems else 0


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    parser.add_argument("--exclude", action="append", default=[], metavar="PATTERN",
                        help="drop tracks that need a matching ticket, directly or transitively")
    parser.add_argument("--include", action="append", default=[], metavar="PATTERN",
                        help="keep only tracks with a matching ticket of their own")
    parser.add_argument("--ready", action="store_true",
                        help="keep only tracks with no unfinished work outside the track")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("tracks")
    sub.add_parser("pick").add_argument(
        "--by", choices=sorted(ORDERS), default="number",
        help="number: lowest track number (default); fewest/most: tickets left in the plan")
    for name in ("plan", "next"):
        sub.add_parser(name).add_argument("track")
    sub.add_parser("check")
    args = parser.parse_args()

    board = Board(find_root(Path.cwd().resolve()))
    board.check_patterns(args.exclude + args.include)
    return {
        "tracks": cmd_tracks,
        "pick": cmd_pick,
        "plan": cmd_plan,
        "next": cmd_next,
        "check": cmd_check,
    }[args.command](board, args)


if __name__ == "__main__":
    sys.exit(main())
