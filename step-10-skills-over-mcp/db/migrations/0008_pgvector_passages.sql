-- Step 08: search by meaning with pgvector.
--
-- Additive only: no existing table, column, row, policy or migration ledger
-- entry is altered or removed. Existing Step 07 data is preserved.

-- 1. Enable pgvector (idempotent).
CREATE EXTENSION IF NOT EXISTS vector;

-- 2. Policy documents: one row per document, scoped to a company.
CREATE TABLE IF NOT EXISTS public.policy_documents (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  title text NOT NULL,
  content text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Policy passages: one row per rule, with its embedding vector.
CREATE TABLE IF NOT EXISTS public.policy_passages (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  document_id text NOT NULL REFERENCES public.policy_documents (id) ON DELETE CASCADE,
  line integer NOT NULL,
  content text NOT NULL,
  embedding vector(1024),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Product descriptions and their embeddings (for find_products).
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- 5. Forced row-level security on the new tables, exactly like Step 06.
ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.policy_documents;
CREATE POLICY tenant_isolation ON public.policy_documents
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON public.policy_passages;
CREATE POLICY tenant_isolation ON public.policy_passages
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- 6. Populate one plain-sentence description for every sample product.
--    The loop sets the transaction-local tenant per company so that forced RLS
--    exposes each company's rows; descriptions are catalog text (identical for
--    every tenant) but are written once per company's row set.
DO $$
DECLARE
  org text;
BEGIN
  FOR org IN SELECT DISTINCT org_id FROM public.products LOOP
    PERFORM set_config('app.tenant_id', org, true);
    UPDATE public.products
    SET description = CASE product_id
      WHEN 'prod-beans'  THEN 'Red kidney beans sold in 1 kg bags, a pantry staple for cooking and stews.'
      WHEN 'prod-coffee' THEN 'Ground coffee beans, medium roast, sold in 500 g bags.'
      WHEN 'prod-flour'  THEN 'Whole wheat flour for baking bread, roti and pastries.'
      WHEN 'prod-oil'    THEN 'Sunflower cooking oil in 1 liter bottles.'
      WHEN 'prod-rice'   THEN 'Basmati long-grain rice, premium quality, in 5 kg bags.'
      WHEN 'prod-sauce'  THEN 'Tomato sauce for pasta and cooking, in 500 ml jars.'
      WHEN 'prod-sugar'  THEN 'Brown sugar for baking and sweetening drinks.'
      WHEN 'prod-tea'    THEN 'Black tea leaves in 250 g boxes.'
      ELSE description
    END
    WHERE org_id = org;
  END LOOP;
END $$;

-- 7. Least-privilege grants for the connector role used by the Worker.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.policy_documents TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.policy_passages TO stockroom_connector;
GRANT USAGE ON TYPE public.vector TO stockroom_connector;
