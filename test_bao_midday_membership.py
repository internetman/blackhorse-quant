"""Offline provenance/eligibility checks; no provider or remote calls."""
import copy
import datetime as dt
import hashlib
import json
import tempfile
import unittest
import urllib.parse
from collections import Counter
from pathlib import Path

import bao_midday_membership as member


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False))


def cached(path, url, payload):
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, allow_nan=False).encode()
    save(path, {"url": url, "sha256": hashlib.sha256(raw).hexdigest(), "payload": payload})


class MembershipTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        # macOS may return /var, an alias of /private/var; evidence paths use
        # the same canonical anchor as the production publisher's private state.
        cls.state = Path(cls.temp.name).resolve() / "state"
        cls.tree = Path(cls.temp.name).resolve() / "production"
        cls.prior = "2026-12-03"
        cls.run_dir = cls.state / "runs" / "close-fixture"
        cls.inputs = cls.run_dir / ("inputs-" + cls.prior)
        cls.proof = cls.run_dir / ("proof-" + cls.prior)
        cls.release = cls.run_dir / "release"
        cls.ready_path = cls.state / "runs" / ("ready-" + cls.prior + ".json")
        calendar = {"schemaVersion": 1, "years": {"2026": {"closures": []}}}
        cursor = dt.date.fromisoformat(cls.prior)
        dates = []
        while len(dates) < 50:
            if cursor.weekday() < 5:
                dates.append(cursor.isoformat())
            cursor -= dt.timedelta(days=1)
        dates.reverse()
        names = [f"industry-{i:02d}" for i in range(86)]
        stocks = {}
        rows = {name: [] for name in names}
        for i in range(4000):
            code, industry = str(600000 + i), names[i % 86]
            stocks["sh." + code] = {"industry": industry, "close": 10.0, "ma20": 10.0,
                                    "volume": 100.0, "date": cls.prior}
            rows[industry].append({"date": cls.prior, "industry": industry, "stock_code": int(code),
                                   "close_price": 10.0, "ma20": 10.0, "volume": 100})
        # Another market is never admitted to the SH/SZ membership or denominator.
        rows[names[0]].append({"date": cls.prior, "industry": names[0], "stock_code": 830001,
                               "close_price": 10.0, "ma20": 10.0, "volume": 100})
        scope = {"asOf": cls.prior, "barStatus": "completed", "sourceDateVerified": True,
                 "scope": "current-86-industry-shsz", "universeCount": 4200, "stocks": stocks,
                 "source": "SCKD exact-date stock_daily_data_by_industry_and_date; 86 source industries"}
        save(cls.inputs / ("universe-" + cls.prior + ".json"), scope)
        save(cls.inputs / "acquisition-identity.json", {"cutoff": cls.prior,
             "calendarSha256": hashlib.sha256(json.dumps(calendar, sort_keys=True).encode()).hexdigest()})
        save(cls.inputs / "acquisition-status.json", {"status": "sources_ready", "asOf": cls.prior,
             "industryCount": 86, "universeCount": 4200, "ffdCalls": 0, "baoRequests": 0})
        stamp = cls.prior + "T16:15:00+08:00"
        cached(cls.inputs / "overview.json", member.OVERVIEW, {"updatedAt": stamp, "markets": [
            {"market": "sse", "stockCount": 2000, "updatedAt": stamp},
            {"market": "szse", "stockCount": 2200, "updatedAt": stamp}]})
        cached(cls.inputs / "industry-frame.json", member.SCKD + "industry_ma20_analysis_page?page=0",
               {"industries": names, "dates": [cls.prior]})
        for index, industry in enumerate(names):
            url = member.SCKD + "stock_daily_data_by_industry_and_date?" + urllib.parse.urlencode(
                {"industry": industry, "date": cls.prior})
            cached(cls.inputs / f"industry-{index:03d}.json", url,
                   {"date": cls.prior, "industry": industry, "data": rows[industry]})
        manifest, archive_hashes = [], {}
        for day in dates:
            native = [{"date": day, "code": code, "close": "10", "preclose": "10", "volume": "100",
                       "amount": "1000", "adjustflag": "3", "tradestatus": "1", "isST": "0"}
                      for code in stocks]
            row_hash = member._digest(native)
            path = cls.proof / ("daily-" + day + ".json")
            save(path, {"provider": "BaoStock", "requestedDate": day, "rows": native,
                        "observedRowCount": len(native), "canonicalRowsSha256": row_hash,
                        "pagination": "native_next_exhausted_without_error"})
            archive_hashes[day] = member._sha(path.read_bytes())
            manifest.append({"date": day, "rows": len(native), "canonicalRowsSha256": row_hash})
        counts = Counter(s["industry"] for s in stocks.values())
        data = {"asOf": cls.prior, "scopeVersion": member.SCOPE, "barStatus": "completed",
                "publicationApproved": True, "publishable": True, "membershipDate": cls.prior,
                "availableMetrics": ["ma20", "ma50"], "universeCount": 4200,
                "latestHistoryCount": 4000, "coveragePct": 100 * 4000 / 4200,
                "generatedAt": stamp, "dailyHistory": {"provider": "BaoStock", "adjustment": "qfq",
                "cutoff": cls.prior, "archiveManifestSha256": member._digest(manifest)},
                "validation": {"coveragePass": True, "independentCloseGatePassed": True,
                "independentCloseChecked": 4000, "independentCloseMismatchCount": 0, "completeDates": dates},
                "rows": [{"industry": name, "series": [{"date": cls.prior, "ma20": {"valid": n},
                         "ma50": {"valid": n}}]} for name, n in counts.items()]}
        status = {"status": "success", "asOf": cls.prior, "expectedCloseDate": cls.prior,
                  "lastCollectedAt": stamp}
        hashes = {}
        for name, obj in zip(member.FILES, (data, status, calendar)):
            save(cls.tree / name, obj)
            save(cls.release / name, obj)
            hashes[name] = member._sha((cls.tree / name).read_bytes())
        cls.ready = {"asOf": cls.prior, "status": "release_ready", "verifiedDates": [cls.prior],
                     "availableMetrics": ["ma20", "ma50"], "runDir": str(cls.run_dir),
                     "releaseDir": str(cls.release), "releaseSha256": hashes,
                     "calendarSha256": hashes[member.FILES[2]], "archiveFilesSha256": archive_hashes,
                     "verifiedCloseChecks": [{"asOf": cls.prior, "universeCount": 4200,
                     "independentCloseChecked": 4000, "independentCloseMismatchCount": 0}]}
        save(cls.ready_path, cls.ready)
        save(cls.run_dir / "close-run.json", cls.ready)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def check(self):
        return member.verified_membership(self.state, self.tree, self.prior)

    def reject_mutation(self, path, mutate, update_digest=False):
        original = path.read_bytes()
        try:
            obj = json.loads(original)
            mutate(obj)
            if update_digest:
                obj["sha256"] = hashlib.sha256(json.dumps(obj["payload"], ensure_ascii=False,
                                     sort_keys=True, allow_nan=False).encode()).hexdigest()
            save(path, obj)
            with self.assertRaises(ValueError):
                self.check()
        finally:
            path.write_bytes(original)

    def test_actual_verified_members_only(self):
        rows = self.check()
        self.assertEqual(len(rows), 4000)
        self.assertEqual(len({r["industry"] for r in rows}), 86)
        self.assertEqual(set(rows[0]), {"code", "secid", "industry", "close"})
        self.assertTrue(all(r["code"].startswith("6") and r["secid"] == "1." + r["code"] for r in rows))
        self.assertNotIn("830001", {r["code"] for r in rows})

    def test_unpublished_checkout_cannot_supply_members(self):
        self.reject_mutation(self.tree / member.FILES[0], lambda d: d.update(asOf="2026-12-02"))

    def test_ready_and_completed_run_must_agree(self):
        self.reject_mutation(self.ready_path, lambda d: d.update(status="running"))

    def test_tampered_raw_payload_digest_rejected(self):
        self.reject_mutation(self.inputs / "industry-000.json",
                             lambda d: d["payload"]["data"][0].update(close_price=12))

    def test_wrong_date_rejected_even_with_valid_digest(self):
        self.reject_mutation(self.inputs / "industry-000.json",
                             lambda d: d["payload"]["data"][0].update(date="2026-12-02"), True)

    def test_duplicate_stock_rejected_even_with_valid_digest(self):
        self.reject_mutation(self.inputs / "industry-000.json",
                             lambda d: d["payload"]["data"].append(copy.deepcopy(d["payload"]["data"][0])), True)

    def test_unlinked_native_archive_rejected(self):
        day = self.ready["verifiedDates"][0]
        self.reject_mutation(self.proof / ("daily-" + day + ".json"),
                             lambda d: d["rows"][0].update(volume="0"))

    def test_original_denominator_is_not_reduced(self):
        self.reject_mutation(self.inputs / "overview.json",
                             lambda d: d["payload"]["markets"][0].update(stockCount=1800), True)

    def test_symlinked_source_cache_rejected(self):
        path = self.inputs / "industry-000.json"
        backup = path.with_suffix(".original")
        path.rename(backup)
        try:
            path.symlink_to(backup)
            with self.assertRaises(ValueError):
                self.check()
        finally:
            path.unlink()
            backup.rename(path)


if __name__ == "__main__":
    unittest.main()
