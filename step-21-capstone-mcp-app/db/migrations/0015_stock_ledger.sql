-- Step 21: stock ledger for inventory and purchasing.
-- Tracks on-hand quantity per product per company, with a receiving log.

CREATE TABLE IF NOT EXISTS public.stock_ledger (
  org_id text NOT NULL,
  product_id text NOT NULL,
  on_hand integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);

CREATE TABLE IF NOT EXISTS public.receiving_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id text NOT NULL,
  product_id text NOT NULL,
  supplier_id text,
  quantity integer NOT NULL CHECK (quantity > 0),
  received_at timestamptz NOT NULL DEFAULT now(),
  received_by text NOT NULL,
  note text
);

CREATE INDEX IF NOT EXISTS receiving_log_org_product_idx
  ON public.receiving_log (org_id, product_id, received_at DESC);

ALTER TABLE public.stock_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_ledger FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_ledger_tenant ON public.stock_ledger
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.receiving_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.receiving_log FORCE ROW LEVEL SECURITY;
CREATE POLICY receiving_log_tenant ON public.receiving_log
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
