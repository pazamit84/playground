-- Up Migration
-- Conventions: money is bigint minor units; currency is char(3) upper case; IDs are text 1–64
-- (event_id 1–128) matching ^[A-Za-z0-9._:-]+$ (validated in code); timestamps are timestamptz UTC.

CREATE TABLE payment (
  payment_id          text NOT NULL,
  platform_id         text NOT NULL,
  vendor_id           text NOT NULL,
  currency            char(3) NOT NULL,
  gross_minor         bigint NOT NULL CHECK (gross_minor > 0),
  fee_minor           bigint NOT NULL CHECK (fee_minor >= 0 AND fee_minor <= gross_minor),
  refunded_minor      bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0 AND refunded_minor <= gross_minor),
  refunded_fee_minor  bigint NOT NULL DEFAULT 0 CHECK (refunded_fee_minor >= 0 AND refunded_fee_minor <= fee_minor),
  fee_rule_version_id uuid NOT NULL REFERENCES fee_rule_version (id),
  event_id            text NOT NULL,
  occurred_at         timestamptz NOT NULL,
  recorded_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (payment_id)
) PARTITION BY HASH (payment_id);

DO $$
BEGIN
  FOR remainder IN 0..15 LOOP
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF payment FOR VALUES WITH (MODULUS 16, REMAINDER %s)',
      'payment_p' || lpad(remainder::text, 2, '0'),
      remainder
    );
  END LOOP;
END
$$;

CREATE TABLE refund (
  refund_id          text PRIMARY KEY,
  payment_id         text NOT NULL,
  platform_id        text NOT NULL,
  vendor_id          text NOT NULL,
  currency           char(3) NOT NULL,
  amount_minor       bigint NOT NULL CHECK (amount_minor > 0),
  fee_reversal_minor bigint NOT NULL CHECK (fee_reversal_minor >= 0),
  event_id           text NOT NULL,
  occurred_at        timestamptz NOT NULL,
  recorded_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_refund_payment ON refund (payment_id);

CREATE TABLE payout (
  payout_id    text PRIMARY KEY,
  platform_id  text NOT NULL,
  vendor_id    text NOT NULL,
  currency     char(3) NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  event_id     text NOT NULL,
  occurred_at  timestamptz NOT NULL,
  recorded_at  timestamptz NOT NULL DEFAULT now()
);

-- PostgreSQL 16 doesn't allow identity columns on partitioned tables (added in 17), so the id comes from a sequence.
CREATE SEQUENCE ledger_entry_id_seq AS bigint;
CREATE TABLE ledger_entry (
  id                  bigint NOT NULL DEFAULT nextval('ledger_entry_id_seq'),
  account_kind        text NOT NULL CHECK (account_kind IN ('vendor', 'platform_fee')),
  platform_id         text NOT NULL,
  vendor_id           text NOT NULL,   -- for platform_fee: the vendor whose transaction produced the fee
  currency            char(3) NOT NULL,
  entry_type          text NOT NULL CHECK (entry_type IN ('payment', 'refund', 'payout')),
  amount_minor        bigint NOT NULL, -- signed effect on THIS account's balance
  gross_minor         bigint NOT NULL, -- signed, vendor view: payment +gross, refund −refund, payout −amount
  fee_minor           bigint NOT NULL, -- signed: payment +fee, refund −reversal, payout 0
  net_minor           bigint NOT NULL, -- signed: gross − fee
  balance_after_minor bigint NOT NULL, -- this account's balance right after this entry, in application order
  event_id            text NOT NULL,
  payment_id          text,
  refund_id           text,
  payout_id           text,
  occurred_at         timestamptz NOT NULL,
  recorded_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);
ALTER SEQUENCE ledger_entry_id_seq OWNED BY ledger_entry.id;

-- Monthly partitions from 2024-01 through three months past the month the migration runs in.
-- Partitions further ahead are created on a schedule by the partition-maintenance job.
DO $$
DECLARE
  month_start timestamp := timestamp '2024-01-01 00:00:00';
  last_month_start timestamp := date_trunc('month', now() AT TIME ZONE 'UTC') + interval '3 months';
BEGIN
  WHILE month_start <= last_month_start LOOP
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF ledger_entry FOR VALUES FROM (%L) TO (%L)',
      'ledger_entry_y' || to_char(month_start, 'YYYY"m"MM'),
      to_char(month_start, 'YYYY-MM-DD HH24:MI:SS') || '+00',
      to_char(month_start + interval '1 month', 'YYYY-MM-DD HH24:MI:SS') || '+00'
    );
    month_start := month_start + interval '1 month';
  END LOOP;
END
$$;
CREATE TABLE ledger_entry_default PARTITION OF ledger_entry DEFAULT;

CREATE INDEX ix_ledger_vendor_hist ON ledger_entry (platform_id, vendor_id, occurred_at DESC, id DESC)
  INCLUDE (currency, entry_type, amount_minor) WHERE account_kind = 'vendor';
CREATE INDEX ix_ledger_platform_asof ON ledger_entry (platform_id, currency, occurred_at)
  INCLUDE (amount_minor) WHERE account_kind = 'platform_fee';
CREATE INDEX ix_ledger_recorded ON ledger_entry (recorded_at);
CREATE INDEX ix_ledger_event ON ledger_entry (event_id);

CREATE TABLE vendor_balance (
  platform_id      text NOT NULL,
  vendor_id        text NOT NULL,
  currency         char(3) NOT NULL,
  balance_minor    bigint NOT NULL DEFAULT 0,  -- may be negative (FR-11)
  last_entry_id    bigint NOT NULL,
  last_applied_at  timestamptz NOT NULL,
  last_occurred_at timestamptz NOT NULL,
  negative_since   timestamptz,                -- set when the balance goes below 0, cleared when ≥ 0
  PRIMARY KEY (platform_id, vendor_id, currency),
  FOREIGN KEY (platform_id, vendor_id) REFERENCES vendor (platform_id, vendor_id)
);
CREATE INDEX ix_vbal_platform_sorted ON vendor_balance (platform_id, currency, balance_minor DESC, vendor_id);
CREATE INDEX ix_vbal_negative ON vendor_balance (negative_since) WHERE balance_minor < 0;

CREATE TABLE platform_fee_balance (
  platform_id      text NOT NULL REFERENCES platform (platform_id),
  currency         char(3) NOT NULL,
  balance_minor    bigint NOT NULL DEFAULT 0,
  last_entry_id    bigint NOT NULL,
  last_applied_at  timestamptz NOT NULL,
  last_occurred_at timestamptz NOT NULL,
  PRIMARY KEY (platform_id, currency)
);

CREATE TABLE fee_daily (
  platform_id text NOT NULL,
  currency    char(3) NOT NULL,
  day         date NOT NULL,                 -- UTC day of the entry's occurred_at
  vendor_id   text NOT NULL,
  fee_minor   bigint NOT NULL DEFAULT 0,     -- net of refund reversals
  PRIMARY KEY (platform_id, currency, day, vendor_id) INCLUDE (fee_minor)
);
CREATE TABLE fee_monthly (
  platform_id text NOT NULL,
  currency    char(3) NOT NULL,
  month       date NOT NULL,                 -- first UTC day of the month
  vendor_id   text NOT NULL,
  fee_minor   bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (platform_id, currency, month, vendor_id) INCLUDE (fee_minor)
);

CREATE TABLE processed_event (
  event_id    text NOT NULL,
  event_type  text NOT NULL CHECK (event_type IN ('payment', 'refund', 'payout', 'unknown')),
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id)
) PARTITION BY HASH (event_id);

DO $$
BEGIN
  FOR remainder IN 0..15 LOOP
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF processed_event FOR VALUES WITH (MODULUS 16, REMAINDER %s)',
      'processed_event_p' || lpad(remainder::text, 2, '0'),
      remainder
    );
  END LOOP;
END
$$;

CREATE TABLE event_issue (
  event_id          text PRIMARY KEY,
  event_type        text NOT NULL CHECK (event_type IN ('payment', 'refund', 'payout', 'unknown')),
  status            text NOT NULL CHECK (status IN ('pending', 'failed', 'resolved')),
  reason            text NOT NULL CHECK (reason IN ('invalid_data', 'unknown_platform', 'no_fee_rule',
                      'unknown_payment', 'exceeds_refundable_amount', 'currency_mismatch',
                      'duplicate_payment_id', 'duplicate_refund_id', 'duplicate_payout_id')),
  detail            text CHECK (char_length(detail) <= 1000),
  payload           jsonb NOT NULL,            -- the canonical candidate object (or raw string) needed for reprocessing
  platform_id       text,
  payment_id        text,                      -- pending refunds wait on this
  first_received_at timestamptz NOT NULL DEFAULT now(),
  last_attempt_at   timestamptz NOT NULL DEFAULT now(),
  attempts          integer NOT NULL DEFAULT 1,
  retry_until       timestamptz,               -- pending only: first_received_at + 24 h
  resolved_at       timestamptz,
  resolved_by       text                       -- 'system' or the operator sub
);
CREATE INDEX ix_issue_status_age ON event_issue (status, first_received_at, event_id);
CREATE INDEX ix_issue_pending_payment ON event_issue (payment_id) WHERE status = 'pending';

-- Down Migration
DROP TABLE event_issue;
DROP TABLE processed_event;
DROP TABLE fee_monthly;
DROP TABLE fee_daily;
DROP TABLE platform_fee_balance;
DROP TABLE vendor_balance;
DROP TABLE ledger_entry;
DROP TABLE payout;
DROP TABLE refund;
DROP TABLE payment;
