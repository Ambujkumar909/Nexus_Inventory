-- Rate limits kept in the database. Kept in each API process's memory before,
-- so a restart reset every limit and two processes allowed twice the limit.
-- UNLOGGED: fast, and losing the counts in a database crash only resets limits.
CREATE UNLOGGED TABLE rate_limit_hits (
  key         text PRIMARY KEY,
  hits        integer NOT NULL,
  window_ends timestamptz NOT NULL
);
