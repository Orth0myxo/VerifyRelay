ALTER TABLE otp_challenges ADD COLUMN code_version integer NOT NULL DEFAULT 1;

ALTER TABLE delivery_records
  ADD COLUMN max_attempts integer NOT NULL DEFAULT 3,
  ADD COLUMN code_version integer NOT NULL DEFAULT 1,
  ADD COLUMN code_expires_at timestamptz,
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN sent_at timestamptz;

CREATE INDEX delivery_records_state_next_attempt_idx
  ON delivery_records (state, next_attempt_at);
