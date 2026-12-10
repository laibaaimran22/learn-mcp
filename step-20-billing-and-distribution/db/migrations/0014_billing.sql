-- Step 20: billing and distribution.
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  monthly_limit INTEGER NOT NULL,
  price_cents INTEGER NOT NULL DEFAULT 0
);

INSERT INTO plans (id, name, monthly_limit, price_cents) VALUES
  ('free', 'Free', 100, 0),
  ('pro', 'Pro', 1000, 2900),
  ('team', 'Team', 10000, 9900)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS company_plans (
  org_id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES plans(id),
  stripe_customer_id TEXT,
  stripe_session_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'active',
  last_event_id TEXT,
  last_event_created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE company_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_plans FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_plans_tenant_isolation ON company_plans;
CREATE POLICY company_plans_tenant_isolation ON company_plans
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE INDEX IF NOT EXISTS company_plans_stripe_session_idx
  ON company_plans (stripe_session_id);

-- Narrow lookup used by the Stripe webhook, which has no signed-in user.
-- It holds no business data beyond the session-to-company link.
CREATE TABLE IF NOT EXISTS stripe_checkout_sessions (
  session_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);