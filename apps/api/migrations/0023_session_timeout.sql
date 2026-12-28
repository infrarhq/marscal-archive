-- expires_at remains the effective deadline for authentication, workspace
-- resolution and cleanup. Only browser sessions with a fixed limit can renew.
-- Older binaries can still insert a row during a rolling upgrade.
ALTER TABLE sessions ADD COLUMN absolute_expires_at timestamptz,
  ADD CONSTRAINT sessions_deadline CHECK (expires_at <= absolute_expires_at);

-- Older sessions record only sign in. Never lengthen an existing lifetime.
UPDATE sessions
   SET absolute_expires_at = LEAST(expires_at, created_at + interval '24 hours'),
       expires_at = LEAST(expires_at, created_at + interval '4 hours');
