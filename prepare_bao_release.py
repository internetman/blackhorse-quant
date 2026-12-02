"""Validate an isolated BaoStock close candidate and prepare aggregate files only."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import re
from pathlib import Path

from complete_breadth import BENCHMARKS
from daily_breadth import validate_snapshot
from ffd_promotion import require_publishable
from market_breadth import ZONE
from trading_calendar import expected_close, is_trading_day


SCOPE = "qfq-shsz-baostock-v1"
METRICS = ("ma20", "ma50")
COUNTS = ("n", "up", "down", "flat")
INDICES = dict(BENCHMARKS)
SNAPSHOT_FIELDS = (
    "schemaVersion", "scopeVersion", "asOf", "barStatus", "availableMetrics",
    "dates", "universeCount", "universeLabel", "excludedMarkets", "latestHistoryCount",
    "coveragePct", "source", "method", "membershipDate", "independentScopeSource",
    "generatedAt", "dateStart", "dateEnd", "expectedCloseDate", "historyCount",
)
HISTORY_FIELDS = (
    "provider", "adjustment", "cutoff", "rawNativeAdjustment", "verifiedSessionCount",
    "archiveManifestSha256",
)
BENCHMARK_FIELDS = (
    "code", "secid", "name", "asOf", "close", "historyCount", "firstDate",
    "lastDate", "provider", "source", "ma50", "ma50Slope20",
)


def need(condition, message):
    if not condition:
        raise ValueError(message)


def fields(value, allowed):
    return {key: value[key] for key in allowed if key in value}


def integer(value):
    return type(value) is int and value >= 0


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def digest(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value)


def public_text(value):
    need(isinstance(value, str) and 0 < len(value) <= 1000 and
         not re.search(r"/Users/|/private/|/home/|\.heima-private-state|[\r\n]", value),
         "Invalid public source text")
    return value


def local_time(value):
    parsed = dt.datetime.fromisoformat(value)
    need(parsed.utcoffset() is not None, "Snapshot timestamp must include a timezone")
    return parsed.astimezone(ZONE)


def session_window(cutoff, calendar, count):
    days = []
    while len(days) < count:
        if is_trading_day(cutoff, calendar):
            days.append(cutoff.isoformat())
        cutoff -= dt.timedelta(days=1)
    return list(reversed(days))


def review_series(series, dates, denominator):
    need([row["date"] for row in series] == dates, "Observation dates disagree")
    public = []
    for point in series:
        n = point["n"]
        need(all(integer(point[key]) for key in COUNTS) and
             n == point["up"] + point["down"] + point["flat"],
             "Invalid participation counts")
        row = fields(point, ("date", *COUNTS))
        for key in METRICS:
            metric = point[key]
            eligible = metric["eligible"]
            need(integer(eligible) and eligible > 0 and eligible == denominator and
                 integer(metric["valid"]) and metric["valid"] == n and
                 integer(metric["above"]) and metric["above"] <= n <= eligible,
                 "Invalid breadth counts")
            covered = n * 100 >= eligible * 95
            need(metric["insufficientCoverage"] is (not covered) and
                 metric["pct"] == (round(100 * metric["above"] / n, 2) if covered else None),
                 "Metric percentages or low-coverage suppression disagree with counts")
            row[key] = fields(metric, ("valid", "above", "eligible", "pct", "insufficientCoverage"))
        for key, direction in (("upPct", "up"), ("downPct", "down")):
            expected = round(100 * point[direction] / n, 2) if n else None
            need(point.get(key) == expected, "Participation percentage disagrees with count")
            row[key] = expected
        for key in ("median", "p25", "p75", "mean"):
            if key in point:
                need(finite(point[key]) if n else point[key] is None, "Invalid distribution metric")
                row[key] = point[key]
        if all(key in row for key in ("p25", "median", "p75")) and n:
            need(row["p25"] <= row["median"] <= row["p75"], "Invalid return quartiles")
        public.append(row)
    return public


def review_samples(evidence, complete):
    samples = evidence["samples"]
    basis = evidence["basis"]
    events = evidence.get("cutoffEventEvidence", [])
    need(evidence.get("passed") is True and evidence.get("representativeOnly") is True and
         evidence.get("independentFactorCompletenessClaim") is False and isinstance(samples, list),
         "Representative adjusted-history proof unavailable")
    unique = {sample["code"] for sample in samples}
    need(len(samples) == len(unique) and all(re.fullmatch(r"(sh\.6|sz\.[03])[0-9]{5}", code) for code in unique),
         "Duplicate or invalid adjusted sample identity")
    need(all(sample["passed"] is True and sample["roundingClassificationDisagreement"] is False and
             finite(sample["maxAbsoluteError"]) and finite(sample["tolerance"]) and
             0 <= sample["maxAbsoluteError"] <= sample["tolerance"] and
             sample["firstDate"] == complete[0] and sample["lastDate"] == complete[-1] and
             sample["rows"] == len(complete) and integer(sample["materialTransitions"]) and
             sample["materialTransitions"] < len(complete) and digest(sample["sampleRowsSha256"])
             for sample in samples),
         "Native adjusted samples did not reconcile")
    with_events = sum(sample["materialTransitions"] > 0 for sample in samples)
    need(0 < with_events < len(samples), "Both event and ordinary samples are required")
    if basis == "native_backward_adjusted_normalized":
        event_codes = {event["code"] for event in events}
        need(evidence.get("forwardPassThroughPreviousClose") is True and events and
             len(events) == len(event_codes) and event_codes <= unique and
             all(event["date"] == complete[-1] and event["cutoffFactorMatches"] is True and
                 event["forwardMissingEvent"] is True and digest(event["factorRowsSha256"])
                 for event in events), "Backward-adjusted fallback lacks cutoff event reconciliation")
    else:
        need(basis == "native_forward_adjusted" and not events, "Unexpected adjusted basis")
    return dict(passed=True, basis=basis, representativeOnly=True, samples=len(samples),
                samplesWithMaterialTransitions=with_events, cutoffEventCount=len(events),
                independentFactorCompletenessClaim=False)


def review_benchmarks(benchmarks, cutoff, calendar):
    need(len(benchmarks) == 5 and {item["secid"]: item["name"] for item in benchmarks} == INDICES,
         "Five distinct benchmark identities required")
    result = []
    for item in benchmarks:
        expected_code = ("sh" if item["secid"].startswith("1.") else "sz") + item["secid"][2:]
        count = item["historyCount"]
        need(item["asOf"] == item.get("lastDate") == cutoff.isoformat() and
             item.get("code") == expected_code and item.get("provider") == "Tencent" and
             integer(count) and 70 <= count <= 250 and
             item.get("firstDate") == session_window(cutoff, calendar, count)[0] and
             all(finite(item[key]) for key in ("close", "ma50", "ma50Slope20")) and
             item["close"] > 0 and item["ma50"] > 0,
             "Same-date benchmark verification failed")
        public_text(item["source"])
        result.append(fields(item, BENCHMARK_FIELDS))
    return result


def review_crosschecks(items, dates, previous, latest, denominator, validation):
    if items is None:
        return None
    need(isinstance(items, list) and items, "Missing per-day close checks")
    result = []
    for item in items:
        checked = item["independentCloseChecked"]
        mismatches = item["independentCloseMismatchCount"]
        total = item["universeCount"]
        need(all(integer(value) for value in (checked, mismatches, total)) and
             total >= 4000 and 0 <= mismatches <= checked <= total and
             (checked - mismatches) * 100 >= total * 95 and mismatches * 100 <= checked,
             "Replayed close check lacks coverage or price agreement")
        result.append(fields(item, ("asOf", "universeCount", "independentCloseChecked",
                                    "independentCloseMismatchCount")))
    actual = [row["asOf"] for row in result]
    expected = [day for day in dates if day > previous.get("asOf", "")]
    need(actual in (expected, [dates[-1]]), "Per-day close checks disagree with newly covered dates")
    last = result[-1]
    need(last["universeCount"] == denominator and
         last["independentCloseChecked"] >= latest["n"] and
         last["independentCloseMismatchCount"] >= validation["independentCloseMismatchCount"],
         "Latest per-day close check disagrees with verified history")
    return result


def review_denominator(evidence, cutoff, denominator):
    if evidence is None:
        return None
    mode = evidence["mode"]
    reference = dt.date.fromisoformat(evidence["referenceDate"])
    exact = mode == "same-date-completed-provider-overview"
    current = evidence["currentProviderSHSZCount"]
    observed = local_time(evidence["currentProviderUpdatedAt"])
    need(evidence.get("denominatorNeverReduced") is True and integer(current) and current > 0 and
         abs(current / denominator - 1) <= .05 and reference <= cutoff and
         (mode == "fixed-saved-denominator" or
          (exact and reference == cutoff and current == denominator and
           observed.date() == cutoff and observed.hour >= 15)),
         "Independent denominator provenance does not match the target")
    return fields(evidence, ("mode", "referenceDate", "currentProviderSHSZCount",
                             "currentProviderUpdatedAt", "denominatorNeverReduced"))


def prepare_release(candidate, previous, calendar, now, *, crosschecks=None, reference_provenance=None):
    """Return reviewed snapshot and status. Caller owns production installation."""
    need(now.utcoffset() is not None, "Review time must include a timezone")
    now = now.astimezone(ZONE)
    day = expected_close(now, calendar)
    cutoff = dt.date.fromisoformat(day)
    validate_snapshot(candidate, day, previous)
    need(candidate.get("schemaVersion") == 1 and candidate.get("scopeVersion") == SCOPE and
         candidate.get("candidateOnly") is True and candidate.get("publicationApproved") is False and
         candidate.get("publishable") is False and candidate.get("availableMetrics") == list(METRICS) and
         candidate.get("universeLabel") == "沪深A股" and candidate.get("excludedMarkets") == ["北交所"] and
         candidate.get("membershipDate") == candidate.get("expectedCloseDate") == day,
         "Unexpected BaoStock candidate identity or scope")
    generated = local_time(candidate["generatedAt"])
    need(dt.datetime.combine(cutoff, dt.time(16), ZONE) <= generated <= now,
         "Snapshot generation time is outside the verified close window")
    dates = candidate["dates"]
    need(6 <= len(dates) <= 30 and candidate["dateStart"] == dates[0] and candidate["dateEnd"] == day,
         "Unexpected observation window")
    complete = session_window(cutoff, calendar, 49 + len(dates))
    history = candidate["dailyHistory"]
    validation = candidate["validation"]
    need(dates == complete[-len(dates):] and validation["completeDates"] == complete and
         history.get("adjustment") == "qfq" and history.get("cutoff") == day and
         history.get("provider") == "BaoStock" and history.get("rawNativeAdjustment") == "3" and
         history.get("verifiedSessionCount") == len(complete) and digest(history.get("archiveManifestSha256")),
         "Adjusted archive provenance disagrees with the exchange calendar")
    denominator = candidate["universeCount"]
    need(integer(denominator), "Invalid stock-pool denominator")
    market = review_series(candidate["market"], dates, denominator)
    latest = market[-1]
    checked = validation["independentCloseChecked"]
    mismatch = validation["independentCloseMismatchCount"]
    need(validation["coveragePass"] is True and validation["independentCloseGatePassed"] is True and
         integer(checked) and integer(mismatch) and latest["n"] + mismatch == checked <= denominator and
         mismatch * 100 <= checked and latest["n"] * 100 >= denominator * 95 and
         candidate["coveragePct"] == round(100 * latest["n"] / denominator, 6) and
         candidate["latestHistoryCount"] == candidate["historyCount"] == latest["n"] and
         candidate.get("providerCounts") == {"BaoStock": latest["n"]},
         "Market coverage or independent close comparison disagrees with verified counts")
    samples = review_samples(validation["representativeQfqComparison"], complete)
    benchmarks = review_benchmarks(candidate["benchmarks"], cutoff, calendar)
    industries = candidate["rows"]
    need(len(industries) == 86 and len({sector["industry"] for sector in industries}) == len(industries),
         "Expected 86 distinct industries")
    public_industries = []
    for sector in industries:
        public_text(sector["industry"])
        series = review_series(sector["series"], dates, sector["series"][-1]["ma20"]["eligible"])
        values = [row["ma20"]["pct"] for row in series]
        past, recent = values[-10:-5], values[-5:]
        avg = sum(recent) / 5 if len(recent) == 5 and None not in recent else None
        slope = avg - sum(past) / 5 if avg is not None and len(past) == 5 and None not in past else None
        public_industries.append(dict(
            industry=sector["industry"], series=series, latest=values[-1], avg5=avg, slope5=slope,
            days70=sum(value is not None and value >= 70 for value in values),
            daysTotal=sum(value is not None for value in values), isCurrentR02=False,
        ))
    for index, point in enumerate(market):
        sector_points = [sector["series"][index] for sector in public_industries]
        need(all(sum(row[key] for row in sector_points) == point[key] for key in COUNTS) and
             all(sum(row[key]["above"] for row in sector_points) == point[key]["above"] and
                 sum(row[key]["eligible"] for row in sector_points) <= point[key]["eligible"]
                 for key in METRICS), "Industry counts do not reconcile to market")

    public_validation = fields(validation, ("coveragePass", "independentCloseGatePassed",
                                            "independentCloseChecked", "independentCloseMismatchCount",
                                            "completeDates"))
    for key in ("basisMethodSource", "formula"):
        if key in validation:
            public_validation[key] = public_text(validation[key])
    for key in ("failureCounts", "nativeEvidence"):
        if key in validation:
            values = validation[key]
            need(isinstance(values, dict) and all(isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9_]+", name)
                and integer(value) for name, value in values.items()), "Invalid aggregate validation counts")
            public_validation[key] = dict(values)
    public_validation["representativeQfqComparison"] = samples
    daily_checks = review_crosschecks(crosschecks, dates, previous, latest, denominator, validation)
    if daily_checks:
        public_validation["replayedCloseChecks"] = daily_checks
    reviewed_reference = review_denominator(reference_provenance, cutoff, denominator)
    if reviewed_reference:
        public_validation["denominatorEvidence"] = reviewed_reference
    for key in ("source", "method", "independentScopeSource"):
        public_text(candidate[key])
    public = fields(candidate, SNAPSHOT_FIELDS)
    public.update(market=market, rows=public_industries, benchmarks=benchmarks,
                  dailyHistory=fields(history, HISTORY_FIELDS), validation=public_validation,
                  providerCounts={"BaoStock": latest["n"]}, publicationApproved=True, publishable=True)
    validate_snapshot(public, day, previous)
    require_publishable(public)
    status = dict(status="success", attemptedAt=now.isoformat(timespec="seconds"), asOf=day,
                  expectedCloseDate=day, coveragePct=public["coveragePct"],
                  availableMetrics=public["availableMetrics"], lastCollectedAt=public["generatedAt"],
                  note="Mac mini completed-date BaoStock breadth, with same-date close and representative adjusted-history validation")
    return public, status


def load(path):
    return json.loads(path.read_bytes())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("candidate", "previous", "calendar", "output"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--crosschecks", type=Path)
    parser.add_argument("--reference-provenance", type=Path)
    args = parser.parse_args()
    calendar = load(args.calendar)
    snapshot, status = prepare_release(
        load(args.candidate), load(args.previous), calendar, dt.datetime.now(ZONE),
        crosschecks=load(args.crosschecks) if args.crosschecks else None,
        reference_provenance=load(args.reference_provenance) if args.reference_provenance else None,
    )
    args.output.mkdir(exist_ok=True)
    need(not any(args.output.iterdir()), "Prepare output must be a fresh directory")
    for name, value in (("market-breadth.json", snapshot), ("market-breadth-status.json", status),
                        ("market-trading-calendar.json", calendar)):
        with (args.output / name).open("x") as stream:
            json.dump(value, stream, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            stream.write("\n")
    print(json.dumps(status, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
