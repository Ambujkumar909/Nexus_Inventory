-- Outgoing email, written in the same transaction as the change it reports
-- (a "transactional outbox"): an approval that rolls back sends no email, and
-- an email is never lost because the mail server was down at that moment.
-- A background worker in the API sends what is due and retries failures.
CREATE TABLE email_outbox (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL CHECK (length(kind) BETWEEN 1 AND 60),
  to_address      text NOT NULL CHECK (length(to_address) BETWEEN 3 AND 254),
  subject         text NOT NULL CHECK (length(subject) BETWEEN 1 AND 300),
  body            text NOT NULL,
  -- A sign-in or password-reset email: its body holds a secret link, so the
  -- body is wiped once sent or given up on, and it is never shown in the app.
  sensitive       boolean NOT NULL DEFAULT false,
  -- Stops the same reminder being queued twice (for example, one per loan and due date).
  dedupe_key      text UNIQUE,
  status          text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'SENDING', 'SENT', 'FAILED')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  -- While SENDING, the worker that claimed it owns it until this time; after that another worker may retry it.
  lease_until     timestamptz,
  -- Not worth sending after this (a sign-in link that has expired).
  expires_at      timestamptz,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  CHECK (status <> 'SENT' OR sent_at IS NOT NULL)
);
CREATE INDEX email_outbox_due_idx ON email_outbox (next_attempt_at) WHERE status IN ('QUEUED', 'SENDING');
CREATE INDEX email_outbox_created_idx ON email_outbox (created_at DESC);
