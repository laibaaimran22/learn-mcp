-- Step 06: row-level security and the indexes the paginated tools need.
--
-- The policy applies to every role, not only to the connector, and FORCE makes
-- it apply to the table owner too. current_setting(..., true) returns NULL when
-- no company is set, so every comparison is NULL and the query fails closed:
-- no company, no rows.

ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.flat_sales
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.flat_sales_1nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales_1nf FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.flat_sales_1nf
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE normalization_2nf.orders_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE normalization_2nf.orders_2nf FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON normalization_2nf.orders_2nf
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE normalization_2nf.products_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE normalization_2nf.products_2nf FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON normalization_2nf.products_2nf
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE normalization_2nf.order_items_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE normalization_2nf.order_items_2nf FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON normalization_2nf.order_items_2nf
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.customers
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.categories
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.products
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.orders
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.order_items
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Keyset pagination reads newest first; the product filter looks up a line.
CREATE INDEX orders_tenant_date_idx
  ON public.orders (org_id, order_date DESC, order_id DESC);
CREATE INDEX orders_tenant_customer_idx
  ON public.orders (org_id, customer_id, order_date DESC);
CREATE INDEX order_items_tenant_product_idx
  ON public.order_items (org_id, product_id, order_id);
