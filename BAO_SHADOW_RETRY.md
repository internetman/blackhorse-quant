# Native Bao private shadow: held retry repair

Mac mini runs this entry point to collect private BaoStock close archives.
The close publisher separately validates and publishes completed aggregates.
Receipts retain the existing provider provenance pin.

## Behavior

- Every invocation makes at most one `provider_once(target)` attempt. The
  anonymous, serial exact-date daily and factor endpoints and all existing native
  row validation remain unchanged. There is no retry loop inside an invocation.
- A trustworthy legacy `held` receipt counts as one attempt on its original
  Beijing date. A later eligible invocation may retry only if neither target
  raw file exists. Oldest held target wins over a newer eligible session.
- Each target has at most three attempts per Beijing natural day, with at least
  600 seconds between attempts. The budget may reopen only on a verified trading
  day at or after 18:10 Beijing. `--max-attempts-per-day` can reduce the cap but
  cannot exceed 3; `--retry-cooldown-seconds` cannot shorten the 600-second floor.
- `pending` is an ambiguous interrupted execution and remains a manual hold.
  Partial/orphan target files, malformed retry provenance/timestamps/budgets,
  and any referenced archive hash mismatch remain holds. Existing verified
  archives are not collected again or overwritten.
- Each receipt retains the prior attempt receipts in `attemptHistory`, budget
  in `attemptsByDate`, and total `attemptNumber`. Failures log allowlisted
  `detailCode` values only; arbitrary provider payloads/errors remain suppressed.

## Scope limit

This minimal repair retries existing held targets. It does not discover a missed
historical session that has no receipt. The close publisher's contiguous-session
proof must continue to reject history gaps; backfill those explicitly using the
existing isolated collection/validation workflow. The script can repair one old
held date per trigger, so a backlog can require more than one trigger.

An independent current-date SCKD universe/overview remains the responsibility of
the close publisher's existing daily inputs cache. This script neither changes
that cache nor reuses an earlier date's SCKD scope as the current date.

## Invocation and observability

Mac mini starts the raw collector at 18:10, 18:23 and 18:38 on weekdays
in Beijing time. The later triggers reuse a verified archive or retry an
eligible held day. The close publisher runs at 18:25, 18:45 and 19:15.

New hold statuses are `retry_cooldown`, `retry_daily_limit`,
`retry_window_hold`, `retry_metadata_hold`, and `archive_partial_hold`.
`archive_integrity_hold` and `reconciliation_pending` retain their strict hold
behavior. A retry response includes both the old `targetDate` and
`latestEligibleDate`. Successful archives still carry explicit false
publication/coverage assertions until the independent full verifier approves.

## Offline verification

`python3 -B -m unittest -v test_bao_mini_shadow_retry.py`

15 checks use temporary private directories and mocked provider functions only:
legacy receipt migration, one oldest-date call, evidence retention, three-attempt
daily cap and next-day reopening, cooldown, weekend/closure/preclose exclusion,
pending hold, partial/orphan hold, verified archive reuse, hash mismatch hold,
invalid provenance/time hold, safe error logging, partial storage failure, and
read-only preview/policy bounds. No provider SDK call or production write occurs.

The original 2026-12-04 subcause cannot be recovered from its generic saved
receipt. The patch records safe validation codes for future failures rather
than claiming a specific historical provider fault.
