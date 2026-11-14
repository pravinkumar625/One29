-- Audit trail for security events (auto-purged after 30 days)
CREATE TABLE IF NOT EXISTS security_events (
  id SERIAL PRIMARY KEY,
  event_type VARCHAR(64) NOT NULL,
  username VARCHAR(32),
  ip_hash VARCHAR(64) NOT NULL,
  details JSONB DEFAULT '{}'::jsonb,
  created BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_security_events_created ON security_events (created);
CREATE INDEX IF NOT EXISTS idx_security_events_type ON security_events (event_type);
