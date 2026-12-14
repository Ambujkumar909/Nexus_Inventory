-- Emails with an expiry (sign-in links, password resets) are sent before the
-- rest; this keeps finding them cheap when status emails pile up.
CREATE INDEX email_outbox_urgent_idx ON email_outbox (next_attempt_at)
  WHERE status IN ('QUEUED', 'SENDING') AND expires_at IS NOT NULL;
