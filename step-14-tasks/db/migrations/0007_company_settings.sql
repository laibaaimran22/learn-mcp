-- Step 07: company settings, one row per company, protected by row-level
-- security like every other business table.
--
-- Neon is the source of truth; Workers KV holds only a short-lived cached copy
-- under `org:<orgId>:settings`, which is invalidated on every write.
--
-- The table lives in `public` next to the Step 06 sales tables and follows the
-- same pattern: the policy applies to every role, FORCE applies it to the owner
-- too, and current_setting(..., true) fails closed when no tenant is set.

CREATE TABLE IF NOT EXISTS public.company_settings (
  organization_id text PRIMARY KEY,
  currency text NOT NULL DEFAULT 'USD'
    CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start integer NOT NULL DEFAULT 1
    CHECK (fiscal_year_start BETWEEN 1 AND 12),
  sales_threshold integer NOT NULL DEFAULT 0
    CHECK (sales_threshold >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.company_settings
  FOR ALL
  USING (organization_id = current_setting('app.tenant_id', true))
  WITH CHECK (organization_id = current_setting('app.tenant_id', true));

-- The connector reads and writes settings but may not change the schema.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    RAISE EXCEPTION 'Role stockroom_connector is missing. Run npm run db:role first.';
  END IF;
  GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_settings TO stockroom_connector;
  REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.company_settings FROM stockroom_connector;
END $$;
