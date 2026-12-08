"""Offline tests. Provider calls are mocked; no SDK, source, or production writes."""
import datetime as dt
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import bao_mini_shadow as shadow


class RetryTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.state=Path(self.temp.name)
        self.calendar={"years":{"2026":{"closures":[]}}}
        self.calls=[]

    def tearDown(self):
        self.temp.cleanup()

    def clock(self,value):
        return dt.datetime.fromisoformat(value+"+08:00")

    def execute_tick(self,value,source=None,**kwargs):
        now=self.clock(value)
        stamp=now.astimezone(dt.timezone.utc).isoformat()
        with mock.patch.object(shadow,"now_utc",return_value=stamp):
            return shadow.tick(now,self.calendar,"2026-12-01",self.state,
                               execute=True,source=source or self.success,**kwargs)

    def success(self,day):
        self.calls.append(day)
        return ({"requestedDate":day,"publicationEligible":False,"observedRowCount":5224},
                {"requestedDate":day,"publicationEligible":False,"observedRowCount":2})

    def failure(self,day):
        self.calls.append(day)
        raise shadow.Rejected("daily_data_not_ready_or_partial")

    def held(self,day="2026-12-04",finished="2026-12-04T18:12:00"):
        end=self.clock(finished).astimezone(dt.timezone.utc)
        record={"targetDate":day,"stage":"private_raw_close_shadow","source":"BaoStock",
                "sourcePin":shadow.PIN,"publicationEligible":False,"publicationVerified":False,
                "startedAtUtc":(end-dt.timedelta(minutes=2)).isoformat(),"finishedAtUtc":end.isoformat(),
                "status":"held","reason":"provider_or_validation_incomplete"}
        shadow.durable(self.state/f"receipt-{day}.json",record)
        return record

    def test_legacy_held_retries_oldest_once_and_preserves_evidence(self):
        original=self.held()
        out=self.execute_tick("2026-12-08T18:23:00")
        self.assertEqual(self.calls,["2026-12-04"])
        self.assertEqual(out["status"],"archived_private")
        self.assertEqual(out["latestEligibleDate"],"2026-12-08")
        record=json.loads((self.state/"receipt-2026-12-04.json").read_text())
        self.assertEqual(record["attemptHistory"],[original])
        self.assertEqual(record["attemptsByDate"],{"2026-12-04":1,"2026-12-08":1})
        self.assertEqual(shadow.sha(shadow.regular_bytes(self.state/record["dailyFile"])),record["dailySha256"])

    def test_cooldown_does_not_call(self):
        self.held("2026-12-08","2026-12-08T18:20:00")
        self.assertEqual(self.execute_tick("2026-12-08T18:23:00")["status"],"retry_cooldown")
        self.assertEqual(self.calls,[])

    def test_three_attempts_per_day_then_next_trading_day_resets(self):
        for value in ("2026-12-08T18:10:00","2026-12-08T18:23:00","2026-12-08T18:38:00"):
            self.assertEqual(self.execute_tick(value,self.failure)["status"],"held")
        self.assertEqual(self.execute_tick("2026-12-08T19:15:00",self.failure)["status"],"retry_daily_limit")
        self.assertEqual(len(self.calls),3)
        out=self.execute_tick("2026-12-09T18:10:00",self.failure)
        self.assertEqual(out["status"],"held")
        self.assertEqual(out["attemptsToday"],1)
        self.assertEqual(out["attemptNumber"],4)
        record=json.loads((self.state/"receipt-2026-12-08.json").read_text())
        self.assertEqual(record["attemptsByDate"],{"2026-12-08":3,"2026-12-09":1})
        self.assertEqual(len(record["attemptHistory"]),3)

    def test_weekend_and_preclose_do_not_reset_retry_budget(self):
        self.held()
        for value in ("2026-12-05T18:23:00","2026-12-07T18:09:00"):
            self.assertEqual(self.execute_tick(value)["status"],"retry_window_hold")
        self.assertEqual(self.calls,[])

    def test_exchange_closure_does_not_open_retry_window(self):
        self.held()
        self.calendar["years"]["2026"]["closures"]=[["2026-12-08","2026-12-08"]]
        self.assertEqual(self.execute_tick("2026-12-08T18:23:00")["status"],"retry_window_hold")
        self.assertEqual(self.calls,[])

    def test_pending_never_retried(self):
        record=self.held()
        record["status"]="pending"
        shadow.durable(self.state/"receipt-2026-12-04.json",record)
        self.assertEqual(self.execute_tick("2026-12-08T18:23:00")["status"],"reconciliation_pending")
        self.assertEqual(self.calls,[])

    def test_partial_files_never_retried(self):
        self.held()
        shadow.durable(self.state/"daily-2026-12-04.json",{})
        self.assertEqual(self.execute_tick("2026-12-08T18:23:00")["status"],"archive_partial_hold")
        self.assertEqual(self.calls,[])

    def test_orphan_files_never_overwritten(self):
        shadow.durable(self.state/"factors-2026-12-08.json",{})
        self.assertEqual(self.execute_tick("2026-12-08T18:23:00")["status"],"archive_partial_hold")
        self.assertEqual(self.calls,[])

    def test_verified_archive_not_collected_again(self):
        self.execute_tick("2026-12-08T18:10:00")
        self.assertEqual(self.execute_tick("2026-12-08T18:23:00")["status"],"already_archived_private")
        self.assertEqual(self.calls,["2026-12-08"])

    def test_archive_digest_mismatch_blocks_all_collection(self):
        self.execute_tick("2026-12-04T18:10:00")
        shadow.durable(self.state/"daily-2026-12-04.json",{"changed":True})
        self.assertEqual(self.execute_tick("2026-12-08T18:23:00")["status"],"archive_integrity_hold")
        self.assertEqual(self.calls,["2026-12-04"])

    def test_invalid_source_pin_or_retry_metadata_blocks(self):
        record=self.held()
        record["sourcePin"]="other"
        shadow.durable(self.state/"receipt-2026-12-04.json",record)
        self.assertEqual(self.execute_tick("2026-12-08T18:23:00")["status"],"reconciliation_pending")
        record["sourcePin"]=shadow.PIN
        record["finishedAtUtc"]="no-date"
        shadow.durable(self.state/"receipt-2026-12-04.json",record)
        self.assertEqual(self.execute_tick("2026-12-08T18:23:00")["status"],"retry_metadata_hold")
        self.assertEqual(self.calls,[])

    def test_safe_rejection_code_and_no_arbitrary_exception_text(self):
        out=self.execute_tick("2026-12-08T18:10:00",self.failure)
        self.assertEqual(out["detailCode"],"daily_data_not_ready_or_partial")
        def unsafe(day):
            raise RuntimeError("SECRET-provider-payload")
        out=self.execute_tick("2026-12-08T18:23:00",unsafe)
        self.assertEqual(out["detailCode"],"transport_or_storage")
        self.assertNotIn("SECRET",json.dumps(out))
        self.assertNotIn("SECRET",(self.state/"receipt-2026-12-08.json").read_text())

    def test_partial_storage_failure_stays_held_on_next_tick(self):
        original=shadow.durable
        def storage(path,data,**kwargs):
            if path.name.startswith("factors-"):
                raise OSError("fake-storage-detail")
            return original(path,data,**kwargs)
        with mock.patch.object(shadow,"durable",side_effect=storage):
            self.assertEqual(self.execute_tick("2026-12-08T18:10:00")["status"],"held")
        self.assertEqual(self.execute_tick("2026-12-08T18:23:00")["status"],"archive_partial_hold")
        self.assertEqual(self.calls,["2026-12-08"])

    def test_oldest_held_and_no_automatic_gap_recapture(self):
        self.held()
        self.held("2026-12-07","2026-12-07T18:12:00")
        self.execute_tick("2026-12-08T18:23:00")
        self.assertEqual(self.calls,["2026-12-04"])

    def test_preview_is_read_only_and_policy_cannot_exceed_daily_cap(self):
        self.held()
        before=sorted(p.name for p in self.state.iterdir())
        out=shadow.tick(self.clock("2026-12-08T18:23:00"),self.calendar,"2026-12-01",self.state,source=self.success)
        self.assertEqual(out["status"],"preview_no_provider")
        self.assertEqual(before,sorted(p.name for p in self.state.iterdir()))
        with self.assertRaises(shadow.Rejected):
            self.execute_tick("2026-12-08T18:23:00",max_attempts_per_day=4)
        with self.assertRaises(shadow.Rejected):
            self.execute_tick("2026-12-08T18:23:00",retry_cooldown=1)
        self.assertEqual(self.calls,[])


if __name__=="__main__":
    unittest.main()
