"""Read an attested BaoStock close's private membership without network or writes.

The public close deliberately contains no stock manifest.  Recover it only from
the stable close runner's release receipt, digest-checked SCKD responses and the
exact native archives linked by the published proof.  Never relabel that close
as the older Tencent scope or infer membership from a current quote endpoint.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import math
import re
import urllib.parse
from collections import Counter
from decimal import Decimal, InvalidOperation
from pathlib import Path
from zoneinfo import ZoneInfo

from trading_calendar import is_trading_day

SCOPE = "qfq-shsz-baostock-v1"
FILES = ("market-breadth.json", "market-breadth-status.json", "market-trading-calendar.json")
SCKD = "https://sckd.dapanyuntu.com/api/api/"
OVERVIEW = "https://beta.dapanyuntu.com/api/heatmap/overview?period=day"
ZONE = ZoneInfo("Asia/Shanghai")


def _fail(message):
    raise ValueError("Bao midday membership: " + message)


def _bytes(path: Path) -> bytes:
    if path.is_symlink() or not path.is_file():
        _fail("missing ordinary evidence file: " + path.name)
    return path.read_bytes()


def _json(path: Path):
    def constant(_):
        _fail("nonfinite JSON value")
    return json.loads(_bytes(path), parse_constant=constant)


def _sha(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _digest(value) -> str:
    return _sha(json.dumps(value, ensure_ascii=False, sort_keys=True,
                           separators=(",", ":"), allow_nan=False).encode())


def _inside(base: Path, value, expected: Path | None = None) -> Path:
    if not isinstance(value, str):
        _fail("missing private evidence path")
    path = Path(value)
    if not path.is_absolute() or not path.resolve().is_relative_to(base):
        _fail("private evidence escaped the publisher state")
    cursor = path
    while cursor != base and cursor != cursor.parent:
        if cursor.is_symlink():
            _fail("symlinked private evidence")
        cursor = cursor.parent
    path = path.resolve()
    if expected is not None and path != expected:
        _fail("unexpected private evidence location")
    return path


def _number(value, positive=False) -> Decimal:
    if isinstance(value, bool) or value is None or str(value).strip() == "":
        _fail("missing numeric source value")
    try:
        out = Decimal(str(value))
    except InvalidOperation:
        _fail("invalid numeric source value")
    if not out.is_finite() or out < 0 or positive and out <= 0:
        _fail("invalid numeric source value")
    return out


def _cached(path, url):
    record = _json(path)
    payload = record.get("payload")
    # exact_close_sources.py uses this (spaced) canonical representation.
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, allow_nan=False).encode()
    if record.get("url") != url or record.get("sha256") != _sha(raw):
        _fail("cached source URL/digest mismatch: " + path.name)
    return payload


def _close_stamp(value, prior):
    if not isinstance(value, str):
        _fail("missing exact-date source timestamp")
    stamp = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if stamp.tzinfo is None:
        _fail("source timestamp has no timezone")
    stamp = stamp.astimezone(ZONE)
    if stamp.date().isoformat() != prior or stamp.hour < 15:
        _fail("source overview is not the exact prior completed close")


def _source_members(inputs, prior, denominator, calendar):
    identity = _json(inputs / "acquisition-identity.json")
    calendar_digest = _sha(json.dumps(calendar, sort_keys=True).encode())
    if identity != {"cutoff": prior, "calendarSha256": calendar_digest}:
        _fail("acquisition identity/calendar mismatch")
    acquired = _json(inputs / "acquisition-status.json")
    if (acquired.get("status") != "sources_ready" or acquired.get("asOf") != prior
            or acquired.get("ffdCalls") != 0 or acquired.get("baoRequests") != 0
            or acquired.get("industryCount") != 86 or acquired.get("universeCount") != denominator):
        _fail("independent source acquisition did not succeed")
    overview = _cached(inputs / "overview.json", OVERVIEW)
    _close_stamp(overview.get("updatedAt"), prior)
    markets = {}
    for row in overview.get("markets", []):
        if row.get("market") in ("sse", "szse"):
            name = row["market"]
            if name in markets or type(row.get("stockCount")) is not int or row["stockCount"] <= 0:
                _fail("invalid independent market denominator")
            _close_stamp(row.get("updatedAt"), prior)
            markets[name] = row["stockCount"]
    if set(markets) != {"sse", "szse"} or sum(markets.values()) != denominator:
        _fail("independent full-market denominator changed")
    frame = _cached(inputs / "industry-frame.json", SCKD + "industry_ma20_analysis_page?page=0")
    names, dates = frame.get("industries"), frame.get("dates")
    if (not isinstance(names, list) or len(names) != 86 or len(set(names)) != 86
            or any(not isinstance(n, str) or not n for n in names)
            or not isinstance(dates, list) or dates != sorted(set(dates)) or prior not in dates):
        _fail("exact-date 86-industry frame missing")
    stocks = {}
    for index, industry in enumerate(names):
        url = SCKD + "stock_daily_data_by_industry_and_date?" + urllib.parse.urlencode(
            {"industry": industry, "date": prior})
        payload = _cached(inputs / f"industry-{index:03d}.json", url)
        if payload.get("date") != prior or payload.get("industry") != industry or not isinstance(payload.get("data"), list):
            _fail("industry response identity/date mismatch")
        for row in payload["data"]:
            if row.get("date") != prior or row.get("industry") != industry:
                _fail("mixed source row date/industry")
            numeric = _number(row.get("stock_code"))
            if numeric != numeric.to_integral_value() or numeric > 999999:
                _fail("invalid source stock identity")
            code = f"{int(numeric):06d}"
            if code[0] not in "036":
                continue
            key = ("sh." if code[0] == "6" else "sz.") + code
            if key in stocks:
                _fail("duplicate source stock across industries")
            close, volume = _number(row.get("close_price")), _number(row.get("volume"))
            ma20 = row.get("ma20")
            ma20 = float(_number(ma20, True)) if ma20 is not None and _number(ma20) > 0 else None
            stocks[key] = {"industry": industry, "close": float(close), "ma20": ma20,
                           "volume": float(volume), "date": prior}
    scope = _json(inputs / f"universe-{prior}.json")
    if (scope.get("asOf") != prior or scope.get("barStatus") != "completed"
            or scope.get("sourceDateVerified") is not True
            or scope.get("scope") != "current-86-industry-shsz"
            or scope.get("universeCount") != denominator or scope.get("stocks") != stocks
            or scope.get("source") != "SCKD exact-date stock_daily_data_by_industry_and_date; 86 source industries"
            or len(stocks) > denominator or len(stocks) * 100 < denominator * 95):
        _fail("saved source universe disagrees with exact-date raw responses")
    return stocks


def _native_bar(row, day, code):
    if (row.get("date") != day or row.get("code") != code or str(row.get("adjustflag")) != "3"
            or str(row.get("tradestatus")) not in {"0", "1"} or str(row.get("isST")) not in {"0", "1"}):
        _fail("invalid native stock observation")
    close, previous = _number(row.get("close"), True), _number(row.get("preclose"), True)
    suspended = str(row["tradestatus"]) == "0"
    volume = Decimal(0) if suspended and row.get("volume") == "" else _number(row.get("volume"))
    amount = Decimal(0) if suspended and row.get("amount") == "" else _number(row.get("amount"))
    if (volume != volume.to_integral_value() or suspended and (volume or amount or close != previous)
            or not suspended and volume <= 0):
        _fail("invalid native trading/suspension state")
    return close, suspended


def _eligible(proof, ready, data, stocks, calendar):
    validation = data["validation"]
    dates = validation.get("completeDates")
    if not isinstance(dates, list) or not 50 <= len(dates) <= 79 or dates != sorted(set(dates)) or dates[-1] != data["asOf"]:
        _fail("missing contiguous native proof history")
    first, last = dt.date.fromisoformat(dates[0]), dt.date.fromisoformat(dates[-1])
    expected = [(first + dt.timedelta(days=i)).isoformat() for i in range((last-first).days + 1)
                if is_trading_day(first + dt.timedelta(days=i), calendar)]
    hashes = ready.get("archiveFilesSha256", {})
    if expected != dates or set(hashes) != set(dates):
        _fail("native archive dates/receipt mismatch")
    archives, manifest = [], []
    for day in dates:
        raw = _bytes(proof / f"daily-{day}.json")
        if _sha(raw) != hashes[day]:
            _fail("native archive file digest mismatch")
        pack = json.loads(raw)
        rows = pack.get("rows")
        pagination = pack.get("pagination")
        legacy = (isinstance(pagination, dict) and pagination.get("iteratorExhausted") is True
                  and isinstance(pagination.get("rowsByNativePageMarker"), dict)
                  and pagination.get("lastSuccessfulPageMarker") in pagination["rowsByNativePageMarker"]
                  and all(type(n) is int and n > 0 for n in pagination["rowsByNativePageMarker"].values())
                  and sum(pagination["rowsByNativePageMarker"].values()) == pack.get("observedRowCount")
                  and pack.get("endpoint") == "query_daily_history_k_AStock"
                  and pack.get("errorCode") == "0" and pack.get("packageVersion") == "0.9.4"
                  and pack.get("dataDateField") == "date")
        if (pack.get("provider") != "BaoStock" or pack.get("requestedDate") != day
                or not isinstance(rows, list) or pack.get("observedRowCount") != len(rows)
                or pack.get("canonicalRowsSha256") != _digest(rows)
                or pagination != "native_next_exhausted_without_error" and not legacy):
            _fail("native archive identity/completeness mismatch")
        by_code = {}
        for row in rows:
            code = row.get("code", "")
            if not re.fullmatch(r"(?:sh\.6\d{5}|sz\.[03]\d{5})", code) or code in by_code or row.get("date") != day:
                _fail("native archive duplicate/security/date mismatch")
            by_code[code] = row
        archives.append(by_code)
        manifest.append({"date": day, "rows": len(rows), "canonicalRowsSha256": _digest(rows)})
    if _digest(manifest) != data["dailyHistory"].get("archiveManifestSha256"):
        _fail("native archives are not linked to the published proof")
    members, mismatch = [], 0
    for code, stock in sorted(stocks.items()):
        try:
            bars = [_native_bar(archive[code], day, code) for day, archive in zip(dates, archives)]
            if bars[-1][1] or _number(stock["volume"]) <= 0:
                continue
            reference = _number(stock["close"], True)
            if abs(bars[-1][0] / reference - 1) > Decimal("0.005"):
                mismatch += 1
                continue
        except (KeyError, ValueError):
            continue
        number = code[3:]
        members.append({"code": number, "secid": ("1." if number[0] == "6" else "0.") + number,
                        "industry": stock["industry"], "close": float(reference)})
    checked = len(members) + mismatch
    if (checked != validation.get("independentCloseChecked")
            or mismatch != validation.get("independentCloseMismatchCount") or mismatch * 100 > checked
            or len(members) != data["latestHistoryCount"] or len(members) * 100 < data["universeCount"] * 95):
        _fail("reconstructed eligibility disagrees with the published close")
    counts = Counter(s["industry"] for s in members)
    if len(counts) != 86 or set(counts) != {row["industry"] for row in data["rows"]}:
        _fail("verified membership does not retain the 86-industry scope")
    for sector in data["rows"]:
        latest = sector["series"][-1]
        if latest.get("date") != data["asOf"] or any(latest[key].get("valid") != counts[sector["industry"]] for key in ("ma20", "ma50")):
            _fail("industry eligibility disagrees with the published close")
    return members


def verified_membership(state: Path, tree: Path, prior: str) -> list[dict]:
    """Return only prior-close verified SH/SZ members in the collector's format.

    ``state`` is the stable private publisher directory; ``tree`` is the fresh
    production checkout containing the exact published close. No fallback or
    remote collection is performed when any provenance or coverage gate fails.
    """
    if dt.date.fromisoformat(prior).isoformat() != prior:
        _fail("invalid prior close date")
    state, tree = Path(state), Path(tree)
    if state.is_symlink() or not state.is_dir() or not tree.is_dir():
        _fail("invalid stable publisher state/checkout")
    state = state.resolve()
    ready_path = state / "runs" / f"ready-{prior}.json"
    ready = _json(ready_path)
    if (ready.get("status") != "release_ready" or ready.get("asOf") != prior
            or prior not in ready.get("verifiedDates", []) or ready.get("availableMetrics") != ["ma20", "ma50"]):
        _fail("missing exact-date release-ready receipt")
    run = _inside(state, ready.get("runDir"))
    release = _inside(state, ready.get("releaseDir"), run / "release")
    if _json(run / "close-run.json") != ready:
        _fail("stable ready receipt disagrees with completed run receipt")
    hashes = ready.get("releaseSha256", {})
    if set(hashes) != set(FILES) or ready.get("calendarSha256") != hashes[FILES[2]]:
        _fail("release receipt file/calendar hashes missing")
    raw = {}
    for name in FILES:
        raw[name] = _bytes(tree / name)
        if _sha(raw[name]) != hashes[name] or _sha(_bytes(release / name)) != hashes[name]:
            _fail("production is not the exact attested release: " + name)
    data, status, calendar = (json.loads(raw[name]) for name in FILES)
    count = data.get("universeCount")
    validation, history = data.get("validation", {}), data.get("dailyHistory", {})
    if (data.get("scopeVersion") != SCOPE or data.get("asOf") != prior or data.get("barStatus") != "completed"
            or data.get("publicationApproved") is not True or data.get("publishable") is not True or data.get("candidateOnly")
            or data.get("membershipDate") != prior or data.get("availableMetrics") != ["ma20", "ma50"]
            or type(count) is not int or count < 4000 or data.get("coveragePct", 0) < 95
            or data.get("latestHistoryCount", 0) * 100 < count * 95
            or history.get("provider") != "BaoStock" or history.get("adjustment") != "qfq" or history.get("cutoff") != prior
            or validation.get("coveragePass") is not True or validation.get("independentCloseGatePassed") is not True
            or status.get("status") != "success" or status.get("asOf") != prior or status.get("expectedCloseDate") != prior
            or status.get("lastCollectedAt") != data.get("generatedAt")
            or not is_trading_day(dt.date.fromisoformat(prior), calendar)):
        _fail("prior close is not an approved complete BaoStock release")
    checks = [v for v in ready.get("verifiedCloseChecks", []) if v.get("asOf") == prior]
    if (len(checks) != 1 or checks[0].get("universeCount") != count
            or any(checks[0].get(key) != validation.get(key) for key in ("independentCloseChecked", "independentCloseMismatchCount"))):
        _fail("release-ready independent close check mismatch")
    inputs = _inside(state, str(run / f"inputs-{prior}"))
    proof = _inside(state, str(run / f"proof-{prior}"))
    stocks = _source_members(inputs, prior, count, calendar)
    members = _eligible(proof, ready, data, stocks, calendar)
    # Neither an advancing checkout nor a replaced ready receipt is accepted.
    if _json(ready_path) != ready or any(_bytes(tree / name) != raw[name] for name in FILES):
        _fail("production or ready receipt changed during membership verification")
    return members
