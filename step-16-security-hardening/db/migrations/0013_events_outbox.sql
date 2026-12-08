-- Step 15: events extension transactional outbox.
CREATE TABLE IF NOT EXISTS events_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);

ALTER TABLE events_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE events_outbox FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS events_outbox_tenant_isolation ON events_outbox;
CREATE POLICY events_outbox_tenant_isolation ON events_outbox
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE INDEX IF NOT EXISTS events_outbox_org_created_idx
  ON events_outbox (org_id, created_at DESC);

CREATE INDEX IF NOT EXISTS events_outbox_unpublished_idx
  ON events_outbox (org_id, published_at) WHERE published_at IS NULL;