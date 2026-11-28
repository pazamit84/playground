---
id: T-028
title: Implement GET /v1/platforms/{platformId}/fees (fee report from daily and monthly aggregates)
milestone: M3
status: todo
depends_on: [T-004, T-005, T-012]
size: M
---

# T-028: Implement GET /v1/platforms/{platformId}/fees (fee report from daily and monthly aggregates)

## Context
Platform admins report the total fees collected over a date range, net of refund reversals, per
currency, as a platform total and broken down by vendor (FR-20, US-4). Summing the ledger would
mean about 180 M rows a year for a large platform, so the report reads the pre-aggregated
`fee_monthly` table for whole months and `fee_daily` for the partial first and last months. A
1-year report on a platform with 5,000 vendors must return in p95 ≤ 2 s (NFR-2).

## Objective
The route returns complete `totals` and a paginated per-vendor breakdown for any range of up to
731 days. AC-21 passes.

## Scope
**In scope**
- `src/ledger/read/fee-report-queries.ts` (new).
- The handler body in `src/api/routes/get-fee-report.ts`.
- Integration tests and an opt-in performance test.

**Out of scope** (handled elsewhere: do not implement)
- Writing the aggregates (T-007, used by T-009 and T-019). Checking them (T-031)

## Inputs from dependencies
- T-011: `src/api/contracts/get-fee-report.ts`: params `{ platformId }`, query
  `{ from: YYYY-MM-DD, to: YYYY-MM-DD, currency?: ISO, limit (1–100, default 50), cursor? }`.
  200 `{ platform_id, from, to, totals: [{ currency, fees }], data: [{ vendor_id, currency, fees }], next_cursor }`.
  Roles: platform_admin, operator. Tenant: platform.
- T-004: `fee_daily (platform_id, currency, day, vendor_id, fee_minor)` with PK
  `(platform_id, currency, day, vendor_id) INCLUDE (fee_minor)`, and `fee_monthly` the same with
  `month` (the first day of the month). Values are signed and net of reversals, bucketed by each
  entry's UTC `occurred_at` day.
- T-005: `platformExists`. T-012: `encodeCursor`, `decodeCursor`, `createTestApi`, `bearer`.
  T-002: `fromMinor`. T-003: the `numeric` result of `SUM(bigint)` arrives as a string → `BigInt(value)`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/ledger/read/fee-report-queries.ts` | |
| modify | `src/api/routes/get-fee-report.ts` | the handler body |
| create | `test/integration/api/fee-report.test.ts` | |
| create | `test/integration/api/fee-report.perf.test.ts` | runs only when `PERF=1` (`describe.skipIf(!process.env.PERF)`) |

**Follow the pattern in:** `src/ledger/read/vendor-balance-list-queries.ts` (T-026) if merged.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```ts
export interface FeeRange { platformId: string; from: string; to: string; currency: string | null } // YYYY-MM-DD inclusive
export interface FeeTotalRow { currency: string; feeMinor: bigint }
export interface FeeVendorRow { vendorId: string; currency: string; feeMinor: bigint }
export interface FeeVendorKey { currency: string; vendorId: string }
export function splitRange(from: string, to: string): { daily: { from: string; to: string }[]; monthly: { from: string; to: string } | null };
// whole months → monthly (first-of-month bounds); leading and trailing partial months → daily
export function getFeeTotals(db: Queryable, r: FeeRange): Promise<FeeTotalRow[]>;                // ORDER BY currency
export function listFeesByVendor(db: Queryable, r: FeeRange, page: PageRequest<FeeVendorKey>): Promise<Page<FeeVendorRow, FeeVendorKey>>;
// ORDER BY currency, vendor_id
```
```http
GET /v1/platforms/P1/fees?from=2026-11-01&to=2026-11-30
→ 200 { "platform_id": "P1", "from": "2026-11-01", "to": "2026-11-30",
        "totals": [ { "currency": "USD", "fees": "15.45" } ],
        "data": [ { "vendor_id": "V1", "currency": "USD", "fees": "15.45" } ], "next_cursor": null }
```

**Behavior and rules**
- **Validation:** `from ≤ to`, otherwise 400. The inclusive span is ≤ 731 days, otherwise 400
  ("date range may not exceed 731 days"). Both bounds are UTC days.
- **splitRange examples:**
  - `2026-11-01..2026-11-30` → monthly `2026-11-01..2026-11-01`, no daily.
  - `2026-11-15..2027-02-10` → daily `2026-11-15..2026-11-30` and `2027-02-01..2027-02-10`, monthly `2026-12-01..2027-01-01`.
  - `2026-11-03..2026-11-05` → daily only.
- **SQL:** one statement that `UNION ALL`s the daily and monthly parts in a subquery, then
  `GROUP BY currency` (totals) or `GROUP BY currency, vendor_id` (breakdown, keyset
  `(currency, vendor_id) > ($c, $v)`, `LIMIT limit+1`). Every part filters `platform_id = $1`
  and the optional currency.
- `totals` is complete on every page. Vendors appear when they have any aggregate row in the
  range, even if the net is 0.
- The cursor key is `{ c: currency, v: vendorId }`, bound to `{ from, to, currency }`.
- Unknown platform (operator) → 404.
- **Perf test** (`PERF=1`): seed 5,000 vendors × (12 monthly + 62 daily rows) ≈ 370k rows with
  `generate_series`, request a 1-year range, and assert the response time is < 2 s locally. Report
  the timing in the test output.

## Provides
- `splitRange`, `getFeeTotals`, `listFeesByVendor`, and a working route.

## Acceptance criteria
- [ ] AC-21: P1 had fees of 10.30 + 10.30 USD and a reversal of −5.15 USD in November (seeded in `fee_daily` and `fee_monthly`) → November total 15.45 USD, broken down by vendor.
- [ ] A range across month boundaries gives the same totals as summing the daily rows directly.
- [ ] A span of 732 days → 400. `from > to` → 400.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| unit | splitRange | the three examples | as stated |
| integration | AC-21 | V1 +1030 (11-05), V2 +1030 (11-12), V1 −515 (11-20), consistent daily and monthly rows | total `"15.45"`, V1 `"5.15"`, V2 `"10.30"` |
| integration | boundary equivalence | random daily rows across 2026-10-20..2027-01-10 with matching monthly sums | the report equals a direct daily sum for several ranges |
| integration | paging | 120 vendors, `limit 50` | 3 pages, totals identical on each |
| integration | currency filter | USD and EUR data | only the requested currency in totals and data |
| integration | span | 2025-01-01..2027-01-02 | 400 |
| integration | tenant | admin of P1 → P2 | 403 |
| perf | NFR-2 | `PERF=1`, 370k rows | < 2 s |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
