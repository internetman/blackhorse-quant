"""Read-only six-bank closing prices. Nothing here accepts account information."""
from __future__ import annotations

import datetime as dt
import json
import logging
import math
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

ZONE = dt.timezone(dt.timedelta(hours=8))
BANKS = ('601398', '601288', '601988', '601939', '601328', '601658')
CODES = BANKS + ('000688', '000300')
SNAPSHOT = Path(__file__).with_name('bank-snapshot.json')
# SSE 2026 and 2027 official exchange closures. Recheck before accepting 2028.
# https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml
# https://www.sse.com.cn/disclosure/dealinstruc/closed/c/c_20261224_10842072.shtml
CLOSED = {
    2026: ((101,103), (215,223), (404,406), (501,505), (619,621), (925,927), (1001,1007)),
    2027: ((101,103), (205,213), (403,405), (501,505), (609,609), (915,915), (1001,1007)),
}


def session(day):
    if day.year not in CLOSED:
        raise ValueError('Unknown exchange calendar')
    md = day.month * 100 + day.day
    return day.weekday() < 5 and not any(a <= md <= b for a, b in CLOSED[day.year])


def expected_close(now):
    now = now.astimezone(ZONE)
    day = now.date() - dt.timedelta(days=int(now.hour < 16))
    while not session(day):
        day -= dt.timedelta(days=1)
    return day.isoformat()


def dates(first, last):
    a, b = dt.date.fromisoformat(first), dt.date.fromisoformat(last)
    days = (a + dt.timedelta(days=i) for i in range((b - a).days + 1))
    return [d.isoformat() for d in days if session(d)]


def number(value, *, zero=False):
    x = float(value)
    if not math.isfinite(x) or x < 0 or (not zero and x == 0):
        raise ValueError('Invalid market data')
    return x


def snapshot():
    return validate_snapshot(json.loads(SNAPSHOT.read_text(encoding='utf-8')))


def validate_snapshot(feed):
    rows = feed['rows']
    if not rows or rows[-1]['date'] != feed['asOf'] or (
            [r['date'] for r in rows] != dates(rows[0]['date'], feed['asOf'])):
        raise ValueError('Incomplete bank snapshot')
    for r in rows:
        if len(r['close']) != 6 or len(r['div']) != 6:
            raise ValueError('Incomplete bank row')
        for x in r['close'] + [r['kc'], r['hs']]:
            number(x)
        # Older study rows have no intraday observations. Never substitute
        # the closing price for a missing low.
        if 'abcLow' in r and number(r['abcLow']) > r['close'][BANKS.index('601288')]:
            raise ValueError('Agricultural Bank low exceeds close')
        for x in r['div']:
            number(x, zero=True)
    return feed


def request_json(base, params, referer):
    req = Request(base + '?' + urlencode(params),
                  headers={'Referer': referer, 'User-Agent': 'Mozilla/5.0'})
    with urlopen(req, timeout=3) as response:
        return json.loads(response.read(1024 * 1024))


def fetch_prices(provider, code, sessions, adjusted=False, *, with_lows=False):
    start, end = sessions[0], sessions[-1]
    if provider == '腾讯':
        symbol = 'sh' + code
        params = {'param': f"{symbol},day,{start},{end},400,{'qfq' if adjusted else ''}"}
        data = request_json('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get',
                            params, 'https://gu.qq.com/')
        if data['code'] != 0:
            raise ValueError('Tencent request failed')
        bars = data['data'][symbol]['qfqday' if adjusted else 'day']
    else:
        params = dict(secid='1.' + code, klt=101, fqt=int(adjusted), lmt=400,
                      beg=start.replace('-', ''), end=end.replace('-', ''),
                      fields1='f1,f2,f3,f4,f5,f6', fields2='f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61')
        data = request_json('https://push2his.eastmoney.com/api/qt/stock/kline/get',
                            params, 'https://quote.eastmoney.com/')['data']
        if data['code'] != code or data['market'] != 1:
            raise ValueError('Wrong market or security')
        bars = [k.split(',') for k in data['klines']]
    selected = [bar for bar in bars if start <= bar[0] <= end]
    if [bar[0] for bar in selected] != sessions:
        raise ValueError('Missing or duplicate dates')
    closes = [number(bar[2]) for bar in selected]
    if not with_lows:
        return closes
    # Both vendors return date, open, close, high, low in this order.
    lows = []
    for bar, close in zip(selected, closes):
        if len(bar) < 5:
            raise ValueError('Missing daily low')
        low, opening, high = number(bar[4]), number(bar[1]), number(bar[3])
        if not (low <= opening <= high and low <= close <= high):
            raise ValueError('Inconsistent OHLC')
        lows.append(low)
    return closes, lows


def cash_actions(code, sessions):
    # EM reports RMB per ten shares. Require a dated distribution; do not
    # treat a rounded change in adjusted closing price as a dividend.
    payload = request_json('https://datacenter-web.eastmoney.com/api/data/v1/get', {
        'reportName': 'RPT_SHAREBONUS_DET', 'columns': 'ALL',
        'filter': f'(SECURITY_CODE="{code}")', 'pageSize': 20, 'pageNumber': 1,
        'sortColumns': 'REPORT_DATE', 'sortTypes': -1, 'source': 'WEB', 'client': 'WEB'
    }, 'https://data.eastmoney.com/')
    result = {}
    for event in payload['result']['data']:
        ex = (event.get('EX_DIVIDEND_DATE') or '')[:10]
        if not sessions[0] < ex <= sessions[-1]:
            continue
        if (event['SECURITY_CODE'] != code or ex not in sessions or ex in result
                or any(float(event.get(x) or 0) for x in ('BONUS_IT_RATIO', 'IT_RATIO', 'BONUS_RATIO'))):
            raise ValueError('Unverified corporate action')
        result[ex] = round(number(event['PRETAX_BONUS_RMB']) / 10, 6)
    return [result.get(day, 0) for day in sessions]


def load_one(item, *, with_lows=False):
    code, anchor, sessions = item
    for provider in ('腾讯', '东方财富'):
        try:
            if with_lows:
                raw, lows = fetch_prices(provider, code, sessions, with_lows=True)
            else:
                raw = fetch_prices(provider, code, sessions)
            if abs(raw[0] - anchor) > .001:
                raise ValueError('Raw price disagrees with last trusted close')
            cash = [0] * len(raw)
            if code in BANKS:
                adjusted = fetch_prices(provider, code, sessions, True)
                offsets = [p - a for p, a in zip(raw, adjusted)]
                if any(abs(x) > .001 for x in offsets):
                    cash = cash_actions(code, sessions)
                    # Forward adjustment with only cash payouts must agree
                    # to within one tick at each end of a dividend interval.
                    if not any(cash) or abs(offsets[-1]) > .001:
                        raise ValueError('Unverified dividend')
                    future = 0.
                    for shift, amount in zip(reversed(offsets), reversed(cash)):
                        if abs(shift - future) > .0101:
                            raise ValueError('Unsupported adjustment')
                        future += amount
                if any(abs((raw[i] + cash[i]) / raw[i-1] - 1) > .102 for i in range(1, len(raw))):
                    raise ValueError('Unexpected bank-price discontinuity')
            if with_lows:
                if any((lows[i] + cash[i]) / raw[i-1] < .898 for i in range(1, len(raw))):
                    raise ValueError('Unexpected low relative to previous close')
                return raw, cash, provider, lows
            return raw, cash, provider
        except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError):
            if provider == '东方财富':
                raise


def refresh(base, target):
    sessions = dates(base['asOf'], target)
    if len(sessions) < 2 or sessions[-1] != target:
        raise ValueError('Invalid update interval')
    row = base['rows'][-1]
    anchors = row['close'] + [row['kc'], row['hs']]
    with ThreadPoolExecutor(max_workers=8) as pool:
        jobs = [pool.submit(load_one, (code, price, sessions), with_lows=code == '601288')
                for code, price in zip(CODES, anchors)]
        series = [job.result() for job in jobs]
    abc_lows = series[BANKS.index('601288')][3]
    rows = list(base['rows'])
    for i, day in enumerate(sessions[1:], 1):
        rows.append(dict(date=day, abcLow=abc_lows[i], kc=series[6][0][i], hs=series[7][0][i],
                         close=[x[0][i] for x in series[:6]], div=[x[1][i] for x in series[:6]]))
    providers = '、'.join(sorted({s[2] for s in series}))
    return dict(asOf=target, status='updated', source='历史快照 + ' + providers + '日线', rows=rows)


_lock = threading.Lock()
_last_good = None
_retry_after = 0.


def get_data():
    """Use an immutable completed close. Failures never overwrite a good series."""
    global _last_good, _retry_after
    with _lock:
        base = _last_good or snapshot()
        try:
            target = expected_close(dt.datetime.now(ZONE))
        except ValueError:
            return dict(base, status='snapshot', expectedAsOf=None, message='交易日历待核对，显示已保存的收盘价')
        if base['asOf'] > target:
            raise ValueError('Snapshot is later than completed session')
        if base['asOf'] == target:
            _last_good = base
            return dict(base, status='verified' if base['status']=='snapshot' else 'updated',
                        expectedAsOf=target, message='收盘日与交易日历一致')
        if time.monotonic() >= _retry_after:
            try:
                _last_good = refresh(base, target)
                _retry_after = 0.
                return dict(_last_good, expectedAsOf=target, message='已补齐收盘行情')
            except Exception as exc:
                logging.warning('Bank close refresh failed: %s', type(exc).__name__)
                _retry_after = time.monotonic() + 120
        return dict(base, status='snapshot', expectedAsOf=target,
                    message='最新收盘数据未通过完整性校验，保留上次快照')
