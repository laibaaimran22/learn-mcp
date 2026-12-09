-- Step 13: reports produced by the generate_sales_report Workflow.
-- One row per Workflow run; tenant-scoped via row-level security.

CREATE TABLE IF NOT EXISTS public.reports (
  report_id text NOT NULL,
  org_id text NOT NULL,
  user_id text NOT NULL,
  year int NOT NULL,
  status text NOT NULL DEFAULT 'running',
  summary jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id)
);

ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.reports;
CREATE POLICY tenant_isolation ON public.reports
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Connector role grants (default privileges from 0006 cover future tables,
-- but be explicit in case this migration runs against an older branch).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON public.reports TO stockroom_connector';
  END IF;
END
$$;