-- Rate limits become token buckets. Each key has a bucket of `capacity` tokens
-- that refills one token every `refill_ms`; a request takes one token or is
-- refused. Bursts up to the capacity pass, and after a refusal the wait is one
-- token's refill (seconds to a minute or two), not the rest of a fixed window.
-- UNLOGGED: fast, and losing buckets in a database crash only refills them.
DROP TABLE rate_limit_hits;
CREATE UNLOGGED TABLE rate_limit_buckets (
  key        text PRIMARY KEY,
  tokens     double precision NOT NULL,
  updated_at timestamptz NOT NULL,
  -- When the bucket is full again; a full bucket is the same as no row, so the sweep drops it.
  full_at    timestamptz NOT NULL,
  -- Whether the last request took a token. Read back by the same statement.
  allowed    boolean NOT NULL
);
CREATE INDEX rate_limit_buckets_full_at ON rate_limit_buckets (full_at);
