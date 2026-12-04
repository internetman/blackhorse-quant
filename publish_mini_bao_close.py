"""Publish only the verified Mac mini close artifacts and verify the live pair."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import datetime as dt
import fcntl
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
from urllib.error import URLError
from urllib.request import Request, urlopen

from daily_breadth import validate_snapshot
from market_breadth import ZONE
from prepare_bao_release import SCOPE
from trading_calendar import expected_close, is_trading_day


BREADTH = "market-breadth.json"
STATUS = "market-breadth-status.json"
CALENDAR = "market-trading-calendar.json"
FILES = (BREADTH, STATUS)
LIVE = "https://www.heimaq.com/"


def git(repo, *args):
    return subprocess.run(["/usr/bin/git", "-C", str(repo), *args],
                          capture_output=True, text=True, timeout=60, check=True).stdout.strip()


def read(path):
    return json.loads(path.read_bytes())


@contextmanager
def checkout(repo, state):
    git(repo, "fetch", "--quiet", "origin", "main")
    with tempfile.TemporaryDirectory(prefix="publish-", dir=state) as temp:
        tree = Path(temp) / "tree"
        git(repo, "worktree", "add", "--quiet", "--detach", str(tree), "FETCH_HEAD")
        try:
            yield tree
        finally:
            git(repo, "worktree", "remove", "--force", str(tree))


def validate_pair(root, calendar, expected, previous=None):
    data, status = (read(root / name) for name in FILES)
    validate_snapshot(data, expected, previous)
    if (data["scopeVersion"] != SCOPE or data.get("publicationApproved") is not True
            or data.get("publishable") is not True or status.get("status") != "success"
            or status.get("asOf") != status.get("expectedCloseDate") or status["asOf"] != expected
            or status.get("lastCollectedAt") != data["generatedAt"]
            or status.get("coveragePct") != data["coveragePct"]
            or not is_trading_day(dt.date.fromisoformat(expected), calendar)):
        raise ValueError("Public close snapshot and status do not agree")
    return data


def verify_live(root, names=FILES):
    hashes = {name: hashlib.sha256((root / name).read_bytes()).hexdigest() for name in names}
    end = time.monotonic() + 100
    while time.monotonic() < end:
        try:
            for name, digest in hashes.items():
                request = Request(LIVE + name, headers={"Cache-Control": "no-cache"})
                with urlopen(request, timeout=8) as response:
                    latest = hashlib.sha256(response.read(8_000_000)).hexdigest()
                if latest != digest:
                    break
            else:
                return
        except (URLError, TimeoutError):
            pass
        time.sleep(5)
    raise RuntimeError("The two published data files could not be verified on the live website")


def release(tree, bundle, expected):
    calendar = read(tree / CALENDAR)
    previous = read(tree / BREADTH)
    if previous.get("asOf") == expected:
        result = validate_pair(tree, calendar, expected)
        verify_live(tree)
        return result, git(tree, "rev-parse", "HEAD"), False
    result = validate_pair(bundle, calendar, expected, previous)
    for name in FILES:
        shutil.copyfile(bundle / name, tree / name)
    git(tree, "add", "--", *FILES)
    git(tree, "diff", "--cached", "--check")
    if set(git(tree, "diff", "--cached", "--name-only").splitlines()) != set(FILES):
        raise ValueError("Only the two approved public files may be staged")
    git(tree, "commit", "-m", f"Publish verified {expected} closing market breadth")
    git(tree, "push", "origin", "HEAD:refs/heads/main")
    verify_live(tree)
    return result, git(tree, "rev-parse", "HEAD"), True


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--repo", required=True, type=Path)
    cli.add_argument("--state", required=True, type=Path)
    cli.add_argument("--bundle", type=Path, help="Optional already-prepared and verified release")
    cli.add_argument("--check-only", action="store_true", help="Verify the current published pair")
    args = cli.parse_args()
    if args.state.stat().st_mode & 0o077:
        raise ValueError("Publisher state directory must be private")
    with (args.state / "publish.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with checkout(args.repo, args.state) as current:
            now = dt.datetime.now(ZONE)
            calendar = read(current / CALENDAR)
            if args.bundle or args.check_only:
                day = expected_close(now, calendar)
            elif now.hour < 18 or not is_trading_day(now.date(), calendar):
                print(json.dumps({"status": "skipped", "reason": "Outside final close schedule"}))
                return
            else:
                day = now.date().isoformat()
            if args.check_only and read(current / BREADTH).get("asOf") != day:
                raise ValueError("Latest exchange close has not been published")
            bundle = args.bundle
            if bundle is None and read(current / BREADTH).get("asOf") != day:
                from run_bao_close import prepare_for_publisher
                bundle = prepare_for_publisher(args.state, current, day)
            data, revision, pushed = release(current, bundle, day)
            print(json.dumps({"status": "verified", "asOf": day, "revision": revision,
                              "pushed": pushed, "coveragePct": data["coveragePct"],
                              "publicationVerified": True}, ensure_ascii=False))


if __name__ == "__main__":
    main()
