"""Collect and publish one verified lunch-break observation from the Mac mini."""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import shutil

from bao_midday_membership import verified_membership
from daily_breadth import run_lock
from market_breadth import ZONE, atomic_json
from midday_breadth import collect, noon_window, validate_midday
from publish_mini_bao_close import BREADTH, CALENDAR, checkout, git, read, verify_live
from trading_calendar import expected_close


MIDDAY = "market-breadth-midday.json"
STATUS = "market-breadth-midday-status.json"
FILES = (MIDDAY, STATUS)


def reviewed_pair(root, day, calendar):
    snap = validate_midday(read(root / MIDDAY), day, calendar)
    status = read(root / STATUS)
    if (status.get("status") != "success" or status.get("session") != "midday"
            or any(status.get(key) != snap.get(key) for key in ("asOf", "coveragePct", "generatedAt"))):
        raise ValueError("Midday snapshot and successful status do not match")
    return snap


def prepare(state, tree, day, prior, calendar):
    evidence = state / "midday-evidence"
    evidence.mkdir(mode=0o700, exist_ok=True)
    bundle = state / "midday-runs" / day
    bundle.mkdir(mode=0o700, parents=True, exist_ok=True)
    base_digest = hashlib.sha256((tree / BREADTH).read_bytes()).hexdigest()
    receipt = bundle / "receipt.json"
    if receipt.exists():
        previous = read(receipt)
        if previous.get("closeSha256") != base_digest or any(
                hashlib.sha256((bundle / name).read_bytes()).hexdigest() != previous.get("sha256", {}).get(name)
                for name in FILES):
            raise ValueError("Saved midday bundle does not match the prior close or its receipt")
        reviewed_pair(bundle, day, calendar)
        return bundle, base_digest

    membership = verified_membership(state, tree, prior)
    snap = collect(root=tree, approved_membership=membership, evidence_root=evidence)
    validate_midday(snap, day, calendar)
    proof = snap["verification"]
    atomic_json(bundle / "private-quote-verification.json", proof)
    manifest = json.dumps(proof["manifest"], sort_keys=True, ensure_ascii=False, allow_nan=False).encode()
    snap["verification"] = {
        "provider": proof["provider"], "validStocks": proof["validStocks"],
        "failedStocks": len(proof["failedStocks"]), "quoteMinAt": proof["quoteMinAt"],
        "quoteMaxAt": proof["quoteMaxAt"], "manifestSha256": hashlib.sha256(manifest).hexdigest(),
    }
    status = {"status": "success", "session": "midday",
              **{key: snap[key] for key in ("asOf", "generatedAt", "observedAt", "coveragePct")}}
    atomic_json(bundle / MIDDAY, snap)
    atomic_json(bundle / STATUS, status)
    atomic_json(receipt, {
        "closeSha256": base_digest,
        "sha256": {name: hashlib.sha256((bundle / name).read_bytes()).hexdigest() for name in FILES},
    })
    return bundle, base_digest


def publish(tree, bundle, base_digest, day, calendar):
    existing = read(tree / MIDDAY)
    if existing.get("asOf", "") > day:
        raise ValueError("Refusing to overwrite a more recent verified midday")
    if existing.get("asOf") == day:
        reviewed_pair(tree, day, calendar)
        return False
    if hashlib.sha256((tree / BREADTH).read_bytes()).hexdigest() != base_digest:
        raise ValueError("Prior close changed while noon quotes were being collected")
    reviewed_pair(bundle, day, calendar)
    for name in FILES:
        shutil.copyfile(bundle / name, tree / name)
    git(tree, "add", "--", *FILES)
    git(tree, "diff", "--cached", "--check")
    if set(git(tree, "diff", "--cached", "--name-only").splitlines()) != set(FILES):
        raise ValueError("Expected only the two independent midday data files")
    git(tree, "commit", "-m", f"Publish verified {day} midday market breadth")
    git(tree, "push", "origin", "HEAD:refs/heads/main")
    return True


def run(repo, state):
    with run_lock(state / "publish.lock"):
        with checkout(repo, state) as base:
            now = dt.datetime.now(ZONE)
            calendar = read(base / CALENDAR)
            if not noon_window(now, calendar):
                return {"status": "skipped", "session": "midday",
                        "reason": "Outside exchange trading-day lunch window"}
            day = now.date().isoformat()
            existing = read(base / MIDDAY)
            if existing.get("asOf") == day:
                snap = reviewed_pair(base, day, calendar)
                verify_live(base, FILES)
                return verified_report(base, snap, False)
            prior = expected_close(now, calendar)
            bundle, base_digest = prepare(state, base, day, prior, calendar)
        # Dashboard updates can advance main during quote collection.
        with checkout(repo, state) as current:
            calendar = read(current / CALENDAR)
            pushed = publish(current, bundle, base_digest, day, calendar)
            snap = reviewed_pair(current, day, calendar)
            verify_live(current, FILES)
            return verified_report(current, snap, pushed)


def verified_report(tree, snap, pushed):
    return {"status": "verified", "session": "midday", "asOf": snap["asOf"],
            "observedAt": snap["observedAt"], "coveragePct": snap["coveragePct"],
            "revision": git(tree, "rev-parse", "HEAD"),
            "pushed": pushed, "publicationVerified": True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--state", type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    state = args.state.resolve(strict=True)
    if state.stat().st_mode & 0o077 or state.stat().st_uid != os.geteuid():
        raise ValueError("Publisher state must be private and owned by the current user")
    try:
        result = run(args.repo, state)
    except RuntimeError as error:
        if str(error) != "Another breadth refresh owns the lock":
            raise
        result = {"status": "skipped", "session": "midday", "reason": str(error)}
    print(json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
