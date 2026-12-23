# Thin-File Reliability Index

Syncs bank transactions from the Banking API into a local store and computes a Reliability Index (0–100) from the stored data.

TypeScript, Node.js 22, Fastify, Vitest. Single process, in-memory store.

## Setup

```bash
npm install
cp .env.example .env   # any non-empty API key works
npm run dev            # http://localhost:3000
npm test
```

## Example requests

```bash
curl -X POST "localhost:3000/api/users/user_1001/sync?from=2025-09-01&to=2026-02-20"
curl "localhost:3000/api/users/user_1001/reliability?as_of=2026-02-20"
```

`from` and `to` on sync are optional. `to` defaults to today (UTC) and `from` to the start of the scoring window ending at `to`.

The reliability response has the fields from the brief, plus `model_version`, a `window` object and a `points` breakdown per part, so a score can be traced back:

```json
{
  "user_id": "user_1001",
  "as_of": "2026-02-20",
  "reliability_index": 64,
  "score_band": "MEDIUM",
  "points": { "income_regularity": 21, "income_coverage": 13, "essential_payments_consistency": 22, "resilience": 8 },
  "drivers": ["Income present in 5/6 months (+21)", "Income covers essential expenses 1.34x (+13)", "..."]
}
```

### Errors

All errors look like `{ "error": { "code": "...", "message": "..." } }`.

| Status | Code | When |
|---|---|---|
| 400 | `invalid_date`, `invalid_range` | A date is missing or not a real `YYYY-MM-DD` date, or `from` is after `to` |
| 404 | `user_not_found`, `user_not_synced` | Unknown to the Banking API (sync), or never synced (reliability) |
| 409 | `sync_coverage_missing` | No single completed sync covers the whole scoring window |
| 422 | `unsupported_currency` | Something is not in EUR |
| 502 | `banking_api_error` | The Banking API failed, timed out or sent a malformed payload |

## Scoring

Window: the month of `as_of` plus the five before it, up to and including `as_of`. Dates are UTC `YYYY-MM-DD` strings; nothing reads the machine's timezone.

| Part | Rule |
|---|---|
| A. Income regularity (0–25) | `round(months_with_income / 6 × 25)` |
| B. Income coverage (0–25) | 10 points per 1x up to 2x, then 2.5 points per extra 1x, capped at 25 (4x) |
| C. Essential payments (0–25) | `round(category_months_present / (6 × essential_categories) × 25)` |
| D. Savings (0 to +25) | `round(good_months / 6 × 25)` |
| D. Negative balance days (0 to −10) | `round(negative_days / window_days × 10)` |
| D. Late fees (0 to −5) | 2 points per `fees` transaction, capped at 5 |
| D. High-risk spending (0 to −5) | Share of spending in `high_risk` categories, full penalty at 10% |

## Time allocation

About 3 hours. Tests were written together with each endpoint.

| Activity | Time |
|---|---|
| Brief, Banking API, setup | ~20 min |
| Sync endpoint and tests | ~20 min |
| Scoring endpoint and tests | ~25 min |
| README | ~25 min |
| Review and cleanup | ~1.5 h |

## Assumptions

1. Income is a credit in an `income` category. I did not use "or is a credit" because transfers into a savings account would then count as income.
2. `good_months` is not defined in the brief. I took it as months with net-positive savings contributions.
3. Negative balance days start from a zero balance on the first day of the window, across all accounts, because the API gives no opening balance.
4. Income with no essential expenses gets the full 25 points for coverage. No transactions at all gives index 0, not an error.
5. One sync has to cover the whole window. Two partial syncs do not combine.

## Left out

Retries and rate limits for the Banking API, persistent storage, corrected or deleted transactions, merging of sync ranges, and everything the brief lists as out of scope. A sync with a future `to` is allowed, because the test data runs to 2027-06.

## Decision record

| Decision | Choice | Why | Limitation | Next step |
|---|---|---|---|---|
| Sync writes | Fetch everything, write only if every call succeeded | A failed sync can't record coverage it doesn't have | Everything is held in memory during a sync | Checkpoints per account for large histories |
| Coverage | One completed sync containing the window | One comparison, easy to test | Says what was requested, not that the data was complete | Merged intervals, reconcile counts with the Banking API |
| Storage | In-memory, only fields scoring needs, integer cents | Allowed by the brief, exact sums | Lost on restart | Relational store, unique transaction ID |
| Dates | `YYYY-MM-DD` strings, UTC only | No timezone bug possible | No ordering within a day | Revisit if the API sends timestamps |
| Scoring | One pure function, `model_version` and `points` in the response | Deterministic, testable without HTTP | Thresholds are constants, scores aren't stored | Persist score, version and inputs; shadow new versions |

## Top three risks before production

1. The score is unvalidated. The thresholds are judgment calls and negative balance days rest on an assumed opening balance, yet the result would affect decisions about people. It needs validation with Data Science and review by Risk/Compliance first.
2. Data completeness is assumed, not checked. No durable store, no reconciliation, no handling of late or corrected transactions.
3. Sensitive financial data is unprotected: no authentication, encryption, retention or deletion.

## Assumption to validate

With the Banking API owner: what point in time does `balance` represent, and are opening balances available? That would replace the zero-balance estimate, which decides up to 10 points.

## Scoring limitations and bias

- Irregular income (freelance, gig, seasonal work) loses points on both regularity and coverage, even when the yearly income is fine.
- Essential payments consistency assumes one lifestyle. Sharing a household, paying rent in cash or having no healthcare costs lowers the score, and these can correlate with age, disability or migration status.
- The savings bonus is worth up to 25 points and mostly tracks disposable income.
- No data scores 0. "Unknown" and "unreliable" are different and should not look the same.
- Nothing has been tested for disparate outcomes across groups.

## AI usage

I used Claude Code throughout, one step at a time. I explored the Banking API myself, directed the code structure and added ESLint and Prettier. Claude wrote the implementation, the tests and the first draft of this README. The scoring model is the one in the brief; the thresholds inside it were proposed by Claude and accepted by me after review. I reviewed every line, and each step was run against the live Banking API and the tests.
