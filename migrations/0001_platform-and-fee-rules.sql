-- Up Migration
CREATE TABLE platform (
  platform_id text PRIMARY KEY CHECK (platform_id ~ '^[A-Za-z0-9._:-]{1,64}$'),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  text NOT NULL
);

CREATE TABLE vendor (
  platform_id    text NOT NULL REFERENCES platform (platform_id),
  vendor_id      text NOT NULL CHECK (vendor_id ~ '^[A-Za-z0-9._:-]{1,64}$'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  first_event_id text,                                   -- null when created by a fee-rule override
  PRIMARY KEY (platform_id, vendor_id)
);

CREATE TABLE fee_rule_version (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_id     text NOT NULL REFERENCES platform (platform_id),
  vendor_id       text,                                  -- null = platform default
  rate_ppm        integer CHECK (rate_ppm BETWEEN 0 AND 1000000),
  fixed_amounts   jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(fixed_amounts) = 'object'),
  effective_from  timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      text NOT NULL,
  created_by_role text NOT NULL CHECK (created_by_role IN ('platform_admin', 'operator')),
  idempotency_key text,
  request_hash    text,
  CHECK (rate_ppm IS NOT NULL OR vendor_id IS NOT NULL),
  FOREIGN KEY (platform_id, vendor_id) REFERENCES vendor (platform_id, vendor_id)
);
-- MATCH SIMPLE: the composite FK is not checked when vendor_id is null (platform default)

CREATE INDEX ix_fee_rule_lookup ON fee_rule_version (platform_id, vendor_id, effective_from DESC, created_at DESC);
CREATE UNIQUE INDEX ux_fee_rule_idem ON fee_rule_version (platform_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Down Migration
DROP TABLE fee_rule_version;
DROP TABLE vendor;
DROP TABLE platform;
