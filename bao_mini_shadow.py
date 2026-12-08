"""Explicit single-day private BaoStock close shadow. No keys, FFD, or publishing."""
from __future__ import annotations

import argparse
import contextlib
import datetime as dt
import fcntl
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import re
import signal
import stat
import tempfile
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo

PIN = "74e9f941851f81b7c3b14eb7ed4298c6c0a5f9e0"
SDK = "0.9.4"
ZONE = ZoneInfo("Asia/Shanghai")
READY_AT = dt.time(18, 10)
DAILY = "date code preclose close volume amount adjustflag tradestatus isST".split()
FACTORS = "code dividOperateDate foreAdjustFactor backAdjustFactor adjustFactor".split()
CODE = re.compile(r"(?:sh|sz)\.[0-9]{6}")
MIN_ROWS = 4000
MAX_ROWS = 6500
HOLD_STATES = {"pending", "held"}
MAX_ATTEMPTS_PER_DAY = 3
RETRY_COOLDOWN_SECONDS = 600
SAFE_REJECTIONS = frozenset({
    "pinned_sdk_not_available", "provider_login_failed", "native_response_status_or_fields",
    "native_row_shape", "native_date_or_identity", "invalid_factor_event_value",
    "native_basis_or_status", "invalid_native_close_cell", "invalid_native_number",
    "response_row_cap_exceeded", "native_pagination_unexhausted",
    "daily_data_not_ready_or_partial", "archive_date_or_scope",
})
CALENDAR_BLOB = "cf45f726536672241fee40a4251d653fc9277198"


class Rejected(ValueError):
    pass


def canonical(value):
    return json.dumps(value,ensure_ascii=True,sort_keys=True,separators=(",",":"),allow_nan=False).encode()


def sha(b):
    return hashlib.sha256(b).hexdigest()


def now_utc():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def verified_calendar(path):
    raw = path.read_bytes()
    identifier = hashlib.sha1(("blob " + str(len(raw)) + "\x00").encode("ascii") + raw).hexdigest()
    if identifier != CALENDAR_BLOB:
        raise Rejected("calendar_does_not_match_reviewed_pin")
    data = json.loads(raw)
    if not isinstance(data.get("years"),dict):
        raise Rejected("calendar_schema")
    return data


def canonical_day(value):
    if dt.date.fromisoformat(value).isoformat()!=value:
        raise Rejected("date_invalid")
    return dt.date.fromisoformat(value)


def session_date(now, calendar, floor):
    if now.utcoffset() is None:
        raise Rejected("timezone_required")
    local = now.astimezone(ZONE)
    # Do not ask for new data before the requested date's source-ready window.
    d = local.date() - dt.timedelta(days=(local.time()<READY_AT))
    earliest = canonical_day(floor)
    for _ in range(14):
        if d < earliest:
            return None
        rec = calendar["years"].get(str(d.year))
        if not isinstance(rec,dict) or not isinstance(rec.get("closures"),list):
            raise Rejected("exchange_year_unverified")
        if d.weekday()<5 and not any(a<=d.isoformat()<=b for a,b in rec["closures"]):
            return d.isoformat()
        d -= dt.timedelta(days=1)
    raise Rejected("no_verified_session")


def private_dir(path):
    s=path.lstat()
    if not path.is_absolute() or not stat.S_ISDIR(s.st_mode) or s.st_uid!=os.getuid() or s.st_mode&0o077:
        raise Rejected("private_state_not_ready")


def regular_bytes(path):
    s=path.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.getuid() or s.st_mode&0o077:
        raise Rejected("private_record_not_regular")
    return path.read_bytes()


def durable(path, data, *, create=False):
    p=None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as out:
            p=Path(out.name)
            out.write(canonical(data))
            out.flush()
            os.fsync(out.fileno())
        if create:
            os.link(p,path)
        else:
            os.replace(p,path)
    finally:
        if p is not None:
            p.unlink(missing_ok=True)


def read_result(rs, fields, target, *, factors=False):
    cols = list(rs.fields)
    if rs.error_code!="0" or len(cols)!=len(set(cols)) or not set(fields)<=set(cols):
        raise Rejected("native_response_status_or_fields")
    limit=1000 if factors else MAX_ROWS
    date_field="dividOperateDate" if factors else "date"
    rows=[]; seen=set(); suspended=0; blanks=0
    slots = [cols.index(k) for k in fields]
    while rs.error_code=="0" and rs.next():
        native=rs.get_row_data()
        if len(native)!=len(cols) or any(not isinstance(native[i],str) for i in slots):
            raise Rejected("native_row_shape")
        row={k:native[i] for k,i in zip(fields,slots)}
        if (row[date_field]!=target or not CODE.fullmatch(row["code"]) or row["code"] in seen):
            raise Rejected("native_date_or_identity")
        seen.add(row["code"])
        try:
            if factors:
                for key in fields[2:]:
                    d=Decimal(row[key])
                    if not d.is_finite() or d<=0:
                        raise Rejected("invalid_factor_event_value")
            else:
                t=row["tradestatus"]
                if t not in {"0","1"} or row["isST"] not in {"0","1"} or row["adjustflag"]!="3":
                    raise Rejected("native_basis_or_status")
                suspended += t=="0"
                for key in ("preclose","close","volume","amount"):
                    if t=="0" and row[key]=="" and key in {"volume","amount"}:
                        blanks+=1
                        continue
                    d=Decimal(row[key])
                    if not d.is_finite() or d<0 or (key in {"preclose","close"} and d==0):
                        raise Rejected("invalid_native_close_cell")
        except InvalidOperation:
            raise Rejected("invalid_native_number") from None
        rows.append(row)
        if len(rows)>limit:
            raise Rejected("response_row_cap_exceeded")
    if rs.error_code!="0":
        raise Rejected("native_pagination_unexhausted")
    if not factors and len(rows)<MIN_ROWS:
        raise Rejected("daily_data_not_ready_or_partial")
    return dict(requestedDate=target,dataDateField=date_field,provider="BaoStock",packageVersion=SDK,
                providerNativeFields=cols,archivedFields=fields,observedRowCount=len(rows),
                providerNativeTimestampField=None,coverageStatement="not_verified",
                positiveEventsOnly=factors,notAbsenceProof=factors,publicationEligible=False,
                canonicalRowsSha256=sha(canonical(rows)),qualityCounts={"suspended":suspended,"nativeBlankCells":blanks},
                pagination="native_next_exhausted_without_error",rows=rows)


def provider_once(target):
    if importlib.metadata.version("baostock")!=SDK:
        raise Rejected("pinned_sdk_not_available")
    import baostock
    # All calls are anonymous, serial, exact-date, and never retried here.
    with open(os.devnull,"w") as quiet,contextlib.redirect_stdout(quiet),contextlib.redirect_stderr(quiet):
        logged=False
        try:
            if baostock.login().error_code!="0":
                raise Rejected("provider_login_failed")
            logged=True
            daily=read_result(baostock.query_daily_history_k_AStock(date=target),DAILY,target)
            factors=read_result(baostock.query_daily_adjust_factor(date=target),FACTORS,target,factors=True)
            return daily,factors
        finally:
            if logged:
                baostock.logout()


def retry_metadata(receipt):
    """Legacy held receipts count as one real attempt; never guess missing timestamps."""
    started=dt.datetime.fromisoformat(receipt["startedAtUtc"])
    finished=dt.datetime.fromisoformat(receipt["finishedAtUtc"])
    if started.utcoffset() is None or finished.utcoffset() is None or finished<started:
        raise Rejected("retry_timestamps_invalid")
    history=receipt.get("attemptHistory",[])
    counts=receipt.get("attemptsByDate")
    if counts is None:
        if history or "attemptNumber" in receipt:
            raise Rejected("retry_budget_invalid")
        counts={started.astimezone(ZONE).date().isoformat():1}
    if not isinstance(counts,dict) or not counts or not isinstance(history,list):
        raise Rejected("retry_budget_invalid")
    for day,count in counts.items():
        canonical_day(day)
        if type(count) is not int or not 1<=count<=MAX_ATTEMPTS_PER_DAY:
            raise Rejected("retry_budget_invalid")
    total=sum(counts.values())
    if len(history)!=total-1 or receipt.get("attemptNumber",total)!=total:
        raise Rejected("retry_budget_invalid")
    if counts.get(started.astimezone(ZONE).date().isoformat(),0)<1:
        raise Rejected("retry_budget_invalid")
    return dict(counts),history,finished


def failure_code(error):
    if isinstance(error,TimeoutError):
        return "provider_timeout"
    if isinstance(error,Rejected):
        return str(error) if str(error) in SAFE_REJECTIONS else "validation_rejected"
    return "transport_or_storage"


def tick(now,calendar,first,state,*,execute=False,source=provider_once,timeout=100,
         max_attempts_per_day=MAX_ATTEMPTS_PER_DAY,retry_cooldown=RETRY_COOLDOWN_SECONDS):
    if type(max_attempts_per_day) is not int or not 1<=max_attempts_per_day<=MAX_ATTEMPTS_PER_DAY:
        raise Rejected("retry_limit_invalid")
    if type(retry_cooldown) is not int or retry_cooldown<RETRY_COOLDOWN_SECONDS:
        raise Rejected("retry_cooldown_invalid")
    target = session_date(now,calendar,first)
    base = dict(targetDate=target,stage="private_raw_close_shadow",publicationVerified=False,
                publicationEligible=False,ffdPointsUsed=0,noonEnabled=False)
    if target is None:
        return dict(base,status="before_first_eligible_close",providerCalls=0)
    if not execute:
        return dict(base,status="preview_no_provider",providerCalls=0)
    private_dir(state)
    lockfd=os.open(state/"close.lock",os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    with os.fdopen(lockfd,"r+") as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            return dict(base,status="busy",providerCalls=0)
        held=[]
        for file in sorted(state.glob("receipt-*.json")):
            j=json.loads(regular_bytes(file))
            if not isinstance(j,dict) or j.get("status") not in {"held","archived_private"}:
                return dict(base,status="reconciliation_pending",providerCalls=0)
            day=j.get("targetDate")
            if not isinstance(day,str) or file.name!=f"receipt-{canonical_day(day)}.json":
                return dict(base,status="archive_integrity_hold",providerCalls=0)
            if j["status"]=="held":
                if (day>target or j.get("source")!="BaoStock" or j.get("sourcePin")!=PIN or
                        j.get("stage")!="private_raw_close_shadow" or
                        j.get("publicationEligible") is not False or j.get("publicationVerified") is not False):
                    return dict(base,status="reconciliation_pending",heldDate=day,providerCalls=0)
                if any(os.path.lexists(state/f"{kind}-{day}.json") for kind in ("daily","factors")):
                    return dict(base,status="archive_partial_hold",heldDate=day,providerCalls=0)
                try:
                    counts,history,finished=retry_metadata(j)
                except (ValueError,TypeError,KeyError):
                    return dict(base,status="retry_metadata_hold",heldDate=day,providerCalls=0)
                held.append((day,j,counts,history,finished))
                continue
            for file_key,hash_key in (("dailyFile","dailySha256"),("factorFile","factorSha256")):
                name=j.get(file_key,"")
                expected=f"{'daily' if file_key=='dailyFile' else 'factors'}-{day}.json"
                if (name!=expected
                        or sha(regular_bytes(state/name))!=j.get(hash_key)):
                    return dict(base,status="archive_integrity_hold",providerCalls=0)
        counts={}; history=[]
        if held:
            target,prior,counts,history,finished=held[0]
            base=dict(base,targetDate=target,latestEligibleDate=base["targetDate"])
            local=now.astimezone(ZONE)
            today=local.date().isoformat()
            if base["latestEligibleDate"]!=today or local.time()<READY_AT:
                return dict(base,status="retry_window_hold",providerCalls=0)
            if counts.get(today,0)>=max_attempts_per_day:
                return dict(base,status="retry_daily_limit",attemptsToday=counts[today],
                            maxAttemptsPerDay=max_attempts_per_day,providerCalls=0)
            retry_at=finished+dt.timedelta(seconds=retry_cooldown)
            if now<retry_at:
                return dict(base,status="retry_cooldown",retryAfterUtc=retry_at.isoformat(),providerCalls=0)
            history=history+[{k:v for k,v in prior.items() if k!="attemptHistory"}]
        receipt=state/f"receipt-{target}.json"
        if receipt.exists() and not held:
            return dict(base,status="already_archived_private",providerCalls=0)
        if any(os.path.lexists(state/f"{kind}-{target}.json") for kind in ("daily","factors")):
            return dict(base,status="archive_partial_hold",providerCalls=0)
        today=now.astimezone(ZONE).date().isoformat()
        counts[today]=counts.get(today,0)+1
        stamp=dict(base,status="pending",startedAtUtc=now_utc(),source="BaoStock",sourcePin=PIN,
                   attemptsByDate=counts,attemptNumber=sum(counts.values()),attemptHistory=history)
        durable(receipt,stamp,create=not held)
        try:
            def stop(_sig,_frame):
                raise TimeoutError("elapsed")
            previous=signal.signal(signal.SIGALRM,stop)
            try:
                signal.alarm(timeout)
                daily,factors=source(target)
            finally:
                signal.alarm(0)
                signal.signal(signal.SIGALRM,previous)
            if (daily.get("requestedDate")!=target or factors.get("requestedDate")!=target or
                    daily.get("publicationEligible") is not False or factors.get("publicationEligible") is not False):
                raise Rejected("archive_date_or_scope")
            dpath,fpath=state/f"daily-{target}.json",state/f"factors-{target}.json"
            durable(dpath,daily,create=True)
            durable(fpath,factors,create=True)
            result=dict(stamp,status="archived_private",finishedAtUtc=now_utc(),
                        dailyFile=dpath.name,dailySha256=sha(regular_bytes(dpath)),
                        factorFile=fpath.name,factorSha256=sha(regular_bytes(fpath)),
                        dailyRows=daily["observedRowCount"],positiveFactorRows=factors["observedRowCount"],
                        negativeEventCoverageVerified=False,marketCoverageVerified=False)
            durable(receipt,result)
            return dict(base,status=result["status"],dailyRows=result["dailyRows"],
                        positiveFactorRows=result["positiveFactorRows"],dataEndpointsObserved=2,
                        attemptNumber=stamp["attemptNumber"],attemptsToday=counts[today])
        except Exception as error:
            # Provider exception strings and payloads never appear in logs.
            reason="provider_timeout" if isinstance(error,TimeoutError) else (
                    "provider_or_validation_incomplete" if isinstance(error,Rejected) else "sdk_transport_or_storage")
            detail=failure_code(error)
            durable(receipt,dict(stamp,status="held",finishedAtUtc=now_utc(),reason=reason,detailCode=detail))
            return dict(base,status="held",reason=reason,detailCode=detail,
                        attemptNumber=stamp["attemptNumber"],attemptsToday=counts[today],
                        maxAttemptsPerDay=max_attempts_per_day,providerCalls="not_confirmed")


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--calendar",required=True,type=Path)
    p.add_argument("--state",required=True,type=Path)
    p.add_argument("--first",required=True)
    p.add_argument("--preview-at",help="Synthetic clock; preview only")
    p.add_argument("--execute",action="store_true")
    p.add_argument("--max-attempts-per-day",type=int,default=MAX_ATTEMPTS_PER_DAY)
    p.add_argument("--retry-cooldown-seconds",type=int,default=RETRY_COOLDOWN_SECONDS)
    a=p.parse_args()
    if a.execute and a.preview_at:
        p.error("synthetic clock is not allowed for real calls")
    os.umask(0o077)
    now=dt.datetime.fromisoformat(a.preview_at) if a.preview_at else dt.datetime.now(ZONE)
    try:
        out=tick(now,verified_calendar(a.calendar),a.first,a.state,execute=a.execute,
                 max_attempts_per_day=a.max_attempts_per_day,retry_cooldown=a.retry_cooldown_seconds)
    except (OSError,ValueError,TypeError,KeyError):
        out=dict(status="config_or_state_hold",publicationVerified=False,ffdPointsUsed=0,noonEnabled=False)
    print(json.dumps(out,sort_keys=True))
    return 0 if out["status"] in {"before_first_eligible_close","preview_no_provider","busy","archived_private","already_archived_private"} else 2


if __name__=="__main__":
    raise SystemExit(main())
