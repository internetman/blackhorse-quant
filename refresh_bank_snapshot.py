"""Publish completed public market bars only. Run after 16:00 Asia/Shanghai."""
import datetime as dt
import json
import os
import sys
import tempfile
from pathlib import Path

import bank_feed as feed


def publish(now):
    local = now.astimezone(feed.ZONE)
    if local.hour < 16:
        raise ValueError('Before daily publication window')
    target = feed.expected_close(local)
    path = feed.SNAPSHOT
    previous = path.read_bytes()
    base = feed.validate_snapshot(json.loads(previous))
    if base['asOf'] == target:
        print('Already current:', target)
        return
    if base['asOf'] > target:
        raise ValueError('Cannot rewind a published close')

    # Refuse to publish partial series, edits to past bars or account metadata.
    result = feed.validate_snapshot(feed.refresh(base, target))
    n = len(base['rows'])
    if result['asOf'] != target or result['rows'][:n] != json.loads(previous)['rows']:
        raise ValueError('Unexpected market history')
    required = {'date', 'close', 'div', 'kc', 'hs'}
    for i, bar in enumerate(result['rows']):
        if set(bar) - {'abcLow'} != required or (i >= n and 'abcLow' not in bar):
            raise ValueError('Unexpected daily row')
    public = dict(asOf=target, source=result['source'], status='snapshot', rows=result['rows'])
    payload = json.dumps(public, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, encoding='utf-8',
                                         prefix='.bank-', delete=False) as f:
            tmp = Path(f.name)
            f.write(payload + '\n')
            f.flush()
            os.fsync(f.fileno())
        tmp.chmod(0o644)
        if previous != path.read_bytes():
            raise ValueError('Snapshot changed during refresh')
        os.replace(tmp, path)
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)
    print('Published', target, 'added', len(result['rows']) - n, 'session(s)')


def main():
    try:
        publish(dt.datetime.now(feed.ZONE))
    except Exception as exc:
        print('Bank snapshot update failed:', type(exc).__name__, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
