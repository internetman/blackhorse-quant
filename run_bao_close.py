#!/usr/bin/env python3
"""Prepare a Mac mini BaoStock close release from verified private archives."""
from __future__ import annotations

import argparse
import datetime as dt
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from daily_breadth import validate_snapshot
from ffd_promotion import require_publishable
from market_breadth import ZONE
from prepare_bao_release import SCOPE, prepare_release
from trading_calendar import expected_close, is_trading_day

SUPPORTED_PIN = "74e9f941851f81b7c3b14eb7ed4298c6c0a5f9e0"
RELEASE_NAMES = ("market-breadth.json", "market-breadth-status.json", "market-trading-calendar.json")
FACTOR_FIELDS = {"code", "dividOperateDate", "foreAdjustFactor", "backAdjustFactor", "adjustFactor"}


def read_json(path):
    return json.loads(path.read_bytes())


def file_sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_tool(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ValueError(f"Cannot load the established Mini tool {name}")
    tool = importlib.util.module_from_spec(spec)
    sys.modules[name] = tool
    spec.loader.exec_module(tool)
    return tool


def ensure_close_date(value, calendar):
    date = dt.date.fromisoformat(value)
    if date.isoformat() != value or not is_trading_day(date, calendar):
        raise ValueError(f"Not an exchange trading date: {value}")
    return date


def copy_private(source, destination):
    if not source.is_file() or source.is_symlink():
        raise ValueError(f"Missing ordinary private evidence file: {source.name}")
    with source.open("rb") as incoming, destination.open("xb") as outgoing:
        shutil.copyfileobj(incoming, outgoing)
    destination.chmod(0o600)


def verify_shadow(day, daily, shadow, proof):
    receipt_path = shadow / f"receipt-{day}.json"
    factors_path = shadow / f"factors-{day}.json"
    if any(not path.is_file() or path.is_symlink() for path in (receipt_path, factors_path)):
        raise ValueError(f"Missing factor archive or shadow receipt: {day}")
    receipt = read_json(receipt_path)
    factors = read_json(factors_path)
    rows = factors.get("rows")
    if (receipt.get("status") != "archived_private" or receipt.get("source") != "BaoStock"
            or receipt.get("sourcePin") != SUPPORTED_PIN or receipt.get("targetDate") != day
            or receipt.get("stage") != "private_raw_close_shadow" or receipt.get("ffdPointsUsed") != 0
            or receipt.get("dailyFile") != daily.name or receipt.get("dailySha256") != file_sha(daily)
            or receipt.get("factorFile") != factors_path.name or receipt.get("factorSha256") != file_sha(factors_path)
            or factors.get("provider") != "BaoStock" or factors.get("requestedDate") != day
            or factors.get("positiveEventsOnly") is not True or factors.get("notAbsenceProof") is not True
            or factors.get("pagination") != "native_next_exhausted_without_error"
            or not isinstance(rows, list) or factors.get("observedRowCount") != len(rows)
            or receipt.get("positiveFactorRows") != len(rows) or factors.get("canonicalRowsSha256") != proof.digest(rows)
            or any(not isinstance(row, dict) or set(row) != FACTOR_FIELDS or row["dividOperateDate"] != day
                   for row in rows)):
        raise ValueError(f"Native daily/factor shadow receipt failed validation: {day}")
    daily_pack = read_json(daily)
    if (receipt.get("dailyRows") != daily_pack.get("observedRowCount")
            or daily_pack.get("provider") != "BaoStock" or daily_pack.get("requestedDate") != day):
        raise ValueError(f"Native daily archive metadata disagrees with receipt: {day}")
    return {"date": day, "dailySha256": receipt["dailySha256"], "factorSha256": receipt["factorSha256"],
            "receiptSha256": file_sha(receipt_path), "positiveFactorRows": len(rows)}


def replay_inputs(source, destination):
    for file in source.iterdir():
        if re.fullmatch(r"overview\.json|industry-frame\.json|industry-[0-9]{3}\.json|benchmark-(sh|sz)[0-9]{6}\.json", file.name):
            copy_private(file, destination / file.name)


def collect_inputs(args, source, inputs, day, calendar, marker, start):
    historical = dt.date.fromisoformat(day) < start.date()
    cached = args.cached_evidence / f"inputs-{day}" if args.cached_evidence else None
    cache_marker = args.state_dir / f"sources-ready-{day}.json"
    if cached is None and cache_marker.is_file():
        stored = read_json(cache_marker)
        if stored.get("asOf") == day and stored.get("calendarSha256") == marker["calendarSha256"]:
            cached = Path(stored["inputsDir"])
            if cached.resolve() != cached or cached.parent.parent != args.state_dir or not cached.is_dir():
                raise ValueError(f"Saved source archive path is invalid for {day}")
    if cached is not None:
        replay_inputs(cached, inputs)
    reference = None
    if historical and args.universe_reference and (cached is None or args.cached_evidence):
        reference = read_json(args.universe_reference)
    acquired = source.collect(day, inputs, calendar, reference, offline=cached is not None, now=start)
    evidence = acquired["denominatorEvidence"]
    if cached is None and evidence["mode"] == "same-date-completed-provider-overview":
        source.save_json(cache_marker, {"asOf": day, "calendarSha256": marker["calendarSha256"],
                                        "inputsDir": str(inputs)})
    return acquired


def verify_candidate(args, stage, day, choice, acquired):
    universe, benchmarks = Path(acquired["universePath"]), Path(acquired["benchmarkPath"])
    verifier = args.proof_dir / "verify_mini.py"
    shared = ["--cutoff", day, "--output-days", str(choice["outputDays"]),
              "--universe", str(universe), "--calendar", str(args.calendar), "--benchmarks", str(benchmarks)]
    command = [sys.executable, "-B", str(verifier), str(stage), *shared]
    if args.cached_evidence:
        for name in ("qfq-samples.json", "hfq-samples.json"):
            source = args.cached_evidence / f"proof-{day}" / name
            if source.exists():
                copy_private(source, stage / name)
        command = [sys.executable, "-B", str(args.proof_dir / "mini_close_dry_run.py"),
                   "--internal-verify", str(stage), "--verifier", str(verifier), *shared]
    with (stage / "verification.log").open("xb") as log:
        os.fchmod(log.fileno(), 0o600)
        try:
            subprocess.run(command, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=args.timeout, umask=0o077)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
            raise ValueError(f"BaoStock close validation failed for {day}; see {stage / 'verification.log'}") from exc
    path = stage / f"candidate-{day}.json"
    candidate = read_json(path)
    if (candidate.get("asOf") != day or candidate.get("candidateOnly") is not True
            or candidate.get("publicationApproved") is not False or candidate.get("publishable") is not False):
        raise ValueError(f"Unexpected isolated verification product for {day}")
    check = candidate["validation"]
    if not check["coveragePass"] or not check["independentCloseGatePassed"]:
        raise ValueError(f"Unverified exchange close {day}")
    return candidate, {"asOf": day, "universeCount": candidate["universeCount"],
                       "independentCloseChecked": check["independentCloseChecked"],
                       "independentCloseMismatchCount": check["independentCloseMismatchCount"]}


def reusable_receipt(path, state, previous_sha, calendar_sha, target_day):
    if not path.is_file():
        return None
    stored = read_json(path)
    if (stored.get("status") != "release_ready" or stored.get("previousSha256") != previous_sha
            or stored.get("calendarSha256") != calendar_sha or stored.get("asOf") != target_day):
        return None
    release = Path(stored["releaseDir"])
    if (release.resolve() != release or release.parent.parent != state or not release.is_dir()
            or set(stored.get("releaseSha256", {})) != set(RELEASE_NAMES)):
        raise ValueError("Saved release directory or hash manifest is invalid")
    if any((release / name).is_symlink() or file_sha(release / name) != stored["releaseSha256"][name]
           for name in RELEASE_NAMES):
        raise ValueError("Saved aggregate release does not match its recorded hashes")
    return dict(stored, reused=True)


def build(args, dry, proof, source, calendar, previous, target, start, marker):
    days = dry.sessions(previous["asOf"], target, calendar)[1:]
    if not days or len(days) > 30:
        raise ValueError("Gap exceeds the supported contiguous BaoStock history window")
    run = Path(tempfile.mkdtemp(prefix=f"close-{target}-", dir=args.state_dir))
    result = dict(marker, runDir=str(run), status="failed", verifiedDates=[])
    archive = run / "archive"
    archive.mkdir(mode=0o700)
    known_digests = {}
    private_evidence = {}
    checks = []
    try:
        # Preserve today's exact-close overview and quotes even if an older gap
        # or a delayed native receipt blocks the publication of this run.
        target_inputs = run / f"inputs-{target}"
        target_inputs.mkdir(mode=0o700)
        target_sources = collect_inputs(args, source, target_inputs, target, calendar, marker, start)
        for required_days, day in enumerate(days, start=1):
            plan = dry.choose_archives(args.seed_dir, args.shadow_dir, day, calendar)
            if plan["missing"]:
                raise ValueError(f"Missing private native daily/receipt files for {', '.join(plan['missing'])}")
            if not 55 <= plan["selectedSessionCount"] <= 79 or plan["outputDays"] < required_days:
                raise ValueError(f"Not enough contiguous native history to cover the full publication gap through {day}")
            stage = run / f"proof-{day}"
            stage.mkdir(mode=0o700)
            for archive_day, path in plan["files"].items():
                staged = archive / path.name
                if archive_day not in known_digests:
                    copy_private(path, staged)
                    known_digests[archive_day] = file_sha(staged)
                    if path.parent.resolve() == args.shadow_dir.resolve() or archive_day in days:
                        private_evidence[archive_day] = verify_shadow(archive_day, staged, args.shadow_dir, proof)
                elif known_digests[archive_day] != file_sha(path):
                    raise ValueError(f"Native archive changed while staging {archive_day}")
                os.link(staged, stage / staged.name)
            acquired = target_sources
            if day != target:
                inputs = run / f"inputs-{day}"
                inputs.mkdir(mode=0o700)
                acquired = collect_inputs(args, source, inputs, day, calendar, marker, start)
            candidate, check = verify_candidate(args, stage, day, plan, acquired)
            checks.append(check)
            result["verifiedDates"].append(day)
            result["verifiedCloseChecks"] = checks
        snapshot, status = prepare_release(candidate, previous, calendar, dt.datetime.now(ZONE),
                                           crosschecks=checks, reference_provenance=acquired["denominatorEvidence"])
        output = run / "release"
        output.mkdir(mode=0o700)
        for name, value in zip(RELEASE_NAMES, (snapshot, status, calendar), strict=True):
            source.save_json(output / name, value)
        result.update(status="release_ready", releaseDir=str(output),
                      coveragePct=snapshot["coveragePct"], availableMetrics=snapshot["availableMetrics"],
                      releaseSha256={name: file_sha(output / name) for name in RELEASE_NAMES})
    except Exception as exc:
        result["error"] = f"{type(exc).__name__}: {exc}"[:500]
        raise
    finally:
        result["archiveFilesSha256"] = known_digests
        result["shadowEvidence"] = list(private_evidence.values())
        result["finishedAt"] = dt.datetime.now(ZONE).isoformat(timespec="seconds")
        source.save_json(run / "close-run.json", result)
    return result


def run_close(args):
    if type(args.timeout) is not int or not 1 <= args.timeout <= 1800:
        raise ValueError("Verification timeout must be within 1–1800 seconds")
    for name in ("previous", "calendar", "seed_dir", "shadow_dir", "proof_dir", "sources_script", "universe_reference", "cached_evidence"):
        path = getattr(args, name)
        if path is not None:
            setattr(args, name, path.resolve(strict=True))
    source = load_tool(args.sources_script, "bao_exact_close_sources")
    source.private_directory(args.state_dir)
    args.state_dir = args.state_dir.resolve(strict=True)
    calendar_raw, previous_raw = args.calendar.read_bytes(), args.previous.read_bytes()
    calendar, previous = json.loads(calendar_raw), json.loads(previous_raw)
    now = dt.datetime.now(ZONE)
    target = expected_close(now, calendar)
    if args.cutoff is not None and args.cutoff != target:
        raise ValueError(f"Cutoff must match the latest finalized exchange close: {target}")
    ensure_close_date(target, calendar)
    old = previous.get("asOf", "")
    ensure_close_date(old, calendar)
    validate_snapshot(previous, old)
    require_publishable(previous)
    if previous.get("scopeVersion") != SCOPE:
        raise ValueError("Previous production base is not the validated BaoStock scope")
    if old > target:
        raise ValueError("Previous production snapshot is ahead of the official close calendar")
    if old == target:
        return {"status": "already_current", "asOf": target, "coveragePct": previous["coveragePct"]}
    marker = {"asOf": target, "previousAsOf": old,
              "previousSha256": hashlib.sha256(previous_raw).hexdigest(),
              "calendarSha256": hashlib.sha256(calendar_raw).hexdigest(), "startedAt": now.isoformat(timespec="seconds")}
    with (args.state_dir / ".close-release.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        ready = args.state_dir / f"ready-{target}.json"
        existing = reusable_receipt(ready, args.state_dir, marker["previousSha256"], marker["calendarSha256"], target)
        if existing:
            return existing
        dry = load_tool(args.proof_dir / "mini_close_dry_run.py", "bao_mini_close_dry_run")
        proof = load_tool(args.proof_dir / "bao_breadth_proof.py", "bao_breadth_proof")
        result = build(args, dry, proof, source, calendar, previous, target, now, marker)
        if file_sha(args.previous) != marker["previousSha256"] or file_sha(args.calendar) != marker["calendarSha256"]:
            raise ValueError("Production base or calendar changed while validating the close")
        source.save_json(ready, result)
        return result


def prepare_for_publisher(state: Path, current_checkout: Path, day: str) -> Path:
    """Publisher entry point. Default replay requires each exact-date overview."""
    state = state.resolve(strict=True)
    config = state / "config.json"
    settings = read_json(config) if config.is_file() else {}
    fields = {
        "seed_dir": state / "seed",
        "shadow_dir": state.parent / "bao-close-shadow",
        "state_dir": state / "runs",
        "proof_dir": state / "tools",
        "sources_script": state / "tools" / "exact_close_sources.py",
        "universe_reference": None,
        "cached_evidence": None,
    }
    if not isinstance(settings, dict) or set(settings) - fields.keys() - {"timeout", "allow_historical_fixed_denominator"}:
        raise ValueError("Unrecognized close publisher configuration")
    for name in fields.keys() & settings.keys():
        if settings[name] is None and fields[name] is None:
            continue
        path = Path(settings[name])
        if not path.is_absolute():
            raise ValueError(f"Close publisher configuration path must be absolute: {name}")
        fields[name] = path
    use_previous = settings.get("allow_historical_fixed_denominator", False)
    if type(use_previous) is not bool or use_previous and fields["universe_reference"] is not None:
        raise ValueError("Select at most one explicitly enabled historical denominator reference")
    previous = current_checkout / RELEASE_NAMES[0]
    if use_previous:
        fields["universe_reference"] = previous
    result = run_close(argparse.Namespace(previous=previous,
                                           calendar=current_checkout / RELEASE_NAMES[2],
                                           cutoff=day, timeout=settings.get("timeout", 600), **fields))
    if result["status"] != "release_ready":
        raise ValueError("The requested close did not produce a verified aggregate bundle")
    return Path(result["releaseDir"])


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ("previous", "calendar", "seed-dir", "shadow-dir", "state-dir", "proof-dir", "sources-script"):
        cli.add_argument("--" + name, required=True, type=Path)
    cli.add_argument("--cutoff", help="Must match the latest finalized exchange close")
    cli.add_argument("--universe-reference", type=Path, help="Verified denominator reference for older gap days only")
    cli.add_argument("--cached-evidence", type=Path, help="Offline replay of exact source and adjusted sample archives")
    cli.add_argument("--timeout", type=int, default=600, help="Seconds allowed for each BaoStock verification")
    os.umask(0o077)
    return run_close(cli.parse_args())


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False, allow_nan=False))
    except (OSError, KeyError, TypeError, ValueError, RuntimeError) as exc:
        print(json.dumps({"status": "failed", "error": f"{type(exc).__name__}: {exc}"[:500]}, ensure_ascii=False), file=sys.stderr)
        raise SystemExit(1)
