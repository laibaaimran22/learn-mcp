-- Step 12: background bulk order imports.
--
-- `imports` records one import started by a tool call: who started it, for which
-- company, how many rows, and how many have finished or failed. `import_rows`
-- records one row per CSV row, so a retried queue message can see that a row
-- already succeeded and skip it. Both tables carry org_id and are protected by
-- row-level security, the same as every other business table.

CREATE TABLE IF NOT EXISTS public.imports (
  import_id text PRIMARY KEY,
  org_id text NOT NULL,
  user_id text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'completed', 'failed', 'refused')),
  total_rows integer NOT NULL DEFAULT 0,
  rows_done integer NOT NULL DEFAULT 0,
  rows_failed integer NOT NULL DEFAULT 0,
  refused_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.imports
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE TABLE IF NOT EXISTS public.import_rows (
  import_id text NOT NULL,
  org_id text NOT NULL,
  row_number integer NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'done', 'failed')),
  order_id text,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (import_id, row_number),
  FOREIGN KEY (import_id) REFERENCES public.imports (import_id) ON DELETE CASCADE
);

ALTER TABLE public.import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_rows FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.import_rows
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE INDEX IF NOT EXISTS import_rows_import_status_idx
  ON public.import_rows (import_id, status);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    RAISE EXCEPTION 'Role stockroom_connector is missing. Run npm run db:role first.';
  END IF;
  GRANT SELECT, INSERT, UPDATE, DELETE ON public.imports TO stockroom_connector;
  GRANT SELECT, INSERT, UPDATE, DELETE ON public.import_rows TO stockroom_connector;
  REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.imports FROM stockroom_connector;
  REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.import_rows FROM stockroom_connector;
END $$;
