/**
 * Every business statement lives here, in one place, so a test can prove that
 * each one filters by the company explicitly.
 *
 * Why the explicit filter if row-level security already hides other rows?
 * RLS fails closed, but a query with no org_id predicate silently returns
 * nothing instead of failing, and it also defeats indexes. Lesson 19.10: RLS
 * is the second guard, not the only one.
 */

/** $1 = the company from the verified token. */
export const FLAT_SOURCE = `
WITH raw_sales AS (
  SELECT
    f.org_id,
    f.source_order_id AS order_id,
    f.order_date,
    f.customer_id AS supplier_id,
    f.customer_name AS supplier_name,
    f.customer_email AS supplier_email,
    f.customer_city AS supplier_city,
    string_to_array(f.product_ids, '|') AS product_ids,
    string_to_array(f.product_names, '|') AS product_names,
    string_to_array(f.category_ids, '|') AS category_ids,
    string_to_array(f.category_names, '|') AS category_names,
    string_to_array(f.unit_prices, '|') AS unit_prices,
    string_to_array(f.quantities, '|') AS quantities
  FROM staging.flat_sales AS f
  WHERE f.org_id = $1
),
sales AS (
  SELECT
    raw.org_id,
    raw.order_id,
    raw.order_date,
    raw.supplier_id,
    raw.supplier_name,
    raw.supplier_email,
    raw.supplier_city,
    raw.product_ids[item.position] AS product_id,
    raw.product_names[item.position] AS product_name,
    raw.category_ids[item.position] AS category_id,
    raw.category_names[item.position] AS category_name,
    raw.unit_prices[item.position]::numeric(10, 2) AS unit_price,
    raw.quantities[item.position]::integer AS quantity
  FROM raw_sales AS raw
  CROSS JOIN LATERAL generate_subscripts(raw.product_ids, 1) AS item(position)
)`;

/** $1 = the company from the verified token. */
export const NORMALIZED_SOURCE = `
WITH sales AS (
  SELECT
    o.org_id,
    o.order_id,
    o.order_date,
    c.supplier_id,
    c.name AS supplier_name,
    c.email AS supplier_email,
    c.city AS supplier_city,
    p.product_id,
    p.name AS product_name,
    category.category_id,
    category.name AS category_name,
    item.unit_price,
    item.quantity
  FROM public.purchase_orders AS o
  JOIN public.purchase_order_items AS item
    ON item.org_id = o.org_id AND item.order_id = o.order_id
  JOIN public.suppliers AS c
    ON c.org_id = o.org_id AND c.supplier_id = o.supplier_id
  JOIN public.products AS p
    ON p.org_id = item.org_id AND p.product_id = item.product_id
  JOIN public.categories AS category
    ON category.org_id = p.org_id AND category.category_id = p.category_id
  WHERE o.org_id = $1
)`;

export const REPORT_SQL = {
  monthly_revenue: `
SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
       round(sum(unit_price * quantity), 2) AS revenue
FROM sales
GROUP BY 1
ORDER BY 1`,
  top_products: `
SELECT product_id, product_name, sum(quantity)::integer AS units_sold,
       round(sum(unit_price * quantity), 2) AS revenue
FROM sales
GROUP BY product_id, product_name
ORDER BY revenue DESC, product_name
LIMIT 5`,
  best_customers: `
SELECT supplier_id, supplier_name, supplier_email,
       round(sum(unit_price * quantity), 2) AS revenue
FROM sales
GROUP BY supplier_id, supplier_name, supplier_email
ORDER BY revenue DESC, supplier_name
LIMIT 5`,
  revenue_by_category: `
SELECT category_id, category_name,
       round(sum(unit_price * quantity), 2) AS revenue
FROM sales
GROUP BY category_id, category_name
ORDER BY revenue DESC, category_name`,
  sales_by_city: `
SELECT supplier_city AS city,
       round(sum(unit_price * quantity), 2) AS revenue
FROM sales
GROUP BY supplier_city
ORDER BY revenue DESC, city`,
  orders_by_month: `
SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
       count(DISTINCT order_id)::integer AS order_count
FROM sales
GROUP BY 1
ORDER BY 1`,
  // A subquery, not a second WITH: the caller already prepends the source CTE.
  average_order_value: `
SELECT to_char(order_month, 'YYYY-MM') AS month,
       round(avg(order_total), 2) AS average_order_value,
       count(*)::integer AS order_count
FROM (
  SELECT order_id, date_trunc('month', order_date) AS order_month,
         sum(unit_price * quantity) AS order_total
  FROM sales
  GROUP BY order_id, date_trunc('month', order_date)
) AS order_totals
GROUP BY order_month
ORDER BY order_month`,
  repeat_customers: `
SELECT count(*)::integer AS repeat_customers
FROM (
  SELECT supplier_id
  FROM sales
  GROUP BY supplier_id
  HAVING count(DISTINCT order_id) > 1
) AS repeat_buyers`,
  largest_orders: `
SELECT order_id, order_date, supplier_name,
       round(sum(unit_price * quantity), 2) AS order_total
FROM sales
GROUP BY order_id, order_date, supplier_name
ORDER BY order_total DESC, order_date, order_id
LIMIT 5`,
  units_sold_by_month: `
SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
       sum(quantity)::integer AS units_sold
FROM sales
GROUP BY 1
ORDER BY 1`,
} as const;

/**
 * Keyset pagination on (order_date DESC, order_id DESC).
 * $1 org, $2 from, $3 to, $4 customer, $5 product,
 * $6 cursor date, $7 cursor order id, $8 limit + 1.
 */
export const LIST_ORDERS_SQL = `
SELECT o.order_id,
       o.order_date,
       o.supplier_id,
       c.name AS supplier_name,
       count(item.line_number)::integer AS line_count,
       round(sum(item.unit_price * item.quantity), 2) AS order_total
FROM public.purchase_orders AS o
JOIN public.suppliers AS c
  ON c.org_id = o.org_id AND c.supplier_id = o.supplier_id
JOIN public.purchase_order_items AS item
  ON item.org_id = o.org_id AND item.order_id = o.order_id
WHERE o.org_id = $1
  AND ($2::date IS NULL OR o.order_date >= $2::date)
  AND ($3::date IS NULL OR o.order_date <= $3::date)
  AND ($4::text IS NULL OR o.supplier_id = $4)
  AND ($5::text IS NULL OR EXISTS (
        SELECT 1 FROM public.purchase_order_items AS filtered
        WHERE filtered.org_id = o.org_id
          AND filtered.order_id = o.order_id
          AND filtered.product_id = $5
      ))
  AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::text))
GROUP BY o.org_id, o.order_id, o.order_date, o.supplier_id, c.name
ORDER BY o.order_date DESC, o.order_id DESC
LIMIT $8`;

/** $1 org, $2 from, $3 to, $4 limit. */
export const SUMMARY_BY_MONTH_SQL = `
${NORMALIZED_SOURCE}
SELECT to_char(date_trunc('month', sales.order_date), 'YYYY-MM') AS bucket,
       round(sum(sales.unit_price * sales.quantity), 2) AS revenue,
       count(DISTINCT sales.order_id)::integer AS order_count,
       sum(sales.quantity)::integer AS units_sold,
       count(*) OVER ()::integer AS total_groups
FROM sales
WHERE ($2::date IS NULL OR sales.order_date >= $2::date)
  AND ($3::date IS NULL OR sales.order_date <= $3::date)
GROUP BY 1
ORDER BY 1 DESC
LIMIT $4`;

/** $1 org, $2 from, $3 to, $4 limit. */
export const SUMMARY_BY_PRODUCT_SQL = `
${NORMALIZED_SOURCE}
SELECT sales.product_id AS bucket,
       min(sales.product_name) AS label,
       round(sum(sales.unit_price * sales.quantity), 2) AS revenue,
       sum(sales.quantity)::integer AS units_sold,
       count(DISTINCT sales.order_id)::integer AS order_count,
       count(*) OVER ()::integer AS total_groups
FROM sales
WHERE ($2::date IS NULL OR sales.order_date >= $2::date)
  AND ($3::date IS NULL OR sales.order_date <= $3::date)
GROUP BY sales.product_id
ORDER BY revenue DESC, label
LIMIT $4`;

/** $1 org, $2 from, $3 to, $4 limit. */
export const SUMMARY_BY_SUPPLIER_SQL = `
${NORMALIZED_SOURCE}
SELECT sales.supplier_id AS bucket,
       min(sales.supplier_name) AS label,
       min(sales.supplier_email) AS email,
       round(sum(sales.unit_price * sales.quantity), 2) AS revenue,
       count(DISTINCT sales.order_id)::integer AS order_count,
       count(*) OVER ()::integer AS total_groups
FROM sales
WHERE ($2::date IS NULL OR sales.order_date >= $2::date)
  AND ($3::date IS NULL OR sales.order_date <= $3::date)
GROUP BY sales.supplier_id
ORDER BY revenue DESC, label
LIMIT $4`;

/** $1 org, $2 customer id. Same statement whether the row is missing or not. */
export const SUPPLIER_BY_ID_SQL = `
SELECT supplier_id
FROM public.suppliers
WHERE org_id = $1 AND supplier_id = $2`;

/** $1 org, $2 product ids. */
export const PRODUCTS_BY_IDS_SQL = `
SELECT product_id, catalog_price
FROM public.products
WHERE org_id = $1 AND product_id = ANY($2::text[])`;

/** $1 org, $2 order id, $3 customer id, $4 order date. */
export const INSERT_ORDER_SQL = `
INSERT INTO public.purchase_orders (org_id, order_id, supplier_id, order_date)
VALUES ($1, $2, $3, $4)`;

/** $1 org, $2 order id, $3 line number, $4 product id, $5 quantity, $6 unit price. */
export const INSERT_ORDER_ITEM_SQL = `
INSERT INTO public.purchase_order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
VALUES ($1, $2, $3, $4, $5, $6)`;

/**
 * Idempotent insert for a submitted draft. The order id is derived from the
 * draft id, so a retry after a network error conflicts instead of creating a
 * second order. Returns the row only when it inserted.
 * $1 org, $2 order id, $3 customer id, $4 order date.
 */
export const INSERT_ORDER_IDEMPOTENT_SQL = `
INSERT INTO public.purchase_orders (org_id, order_id, supplier_id, order_date)
VALUES ($1, $2, $3, $4)
ON CONFLICT (org_id, order_id) DO NOTHING
RETURNING order_id`;

/** Same idempotency for the lines of a submitted draft. */
export const INSERT_ORDER_ITEM_IDEMPOTENT_SQL = `
INSERT INTO public.purchase_order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (org_id, order_id, line_number) DO NOTHING`;

/** Catalog metadata only: no tenant rows, so no org_id predicate is possible. */
/**
 * Step 07: company settings live in Neon and are protected by row-level
 * security, so every statement filters on the tenant column and passes the
 * verified company id as a parameter.
 */
export const SELECT_COMPANY_SETTINGS_SQL = `
  SELECT currency, fiscal_year_start, sales_threshold, playbook
  FROM public.company_settings
  WHERE organization_id = $1
`;

export const UPSERT_COMPANY_SETTINGS_SQL = `
  INSERT INTO public.company_settings (
    organization_id,
    currency,
    fiscal_year_start,
    sales_threshold,
    updated_at
  )
  VALUES ($1, $2, $3, $4, now())
  ON CONFLICT (organization_id) DO UPDATE
    SET currency = EXCLUDED.currency,
        fiscal_year_start = EXCLUDED.fiscal_year_start,
        sales_threshold = EXCLUDED.sales_threshold,
        updated_at = now()
  RETURNING currency, fiscal_year_start, sales_threshold, playbook
`;

export const UPSERT_COMPANY_PLAYBOOK_SQL = `
  INSERT INTO public.company_settings (
    organization_id,
    playbook,
    updated_at
  )
  VALUES ($1, $2, now())
  ON CONFLICT (organization_id) DO UPDATE
    SET playbook = EXCLUDED.playbook,
        updated_at = now()
  RETURNING currency, fiscal_year_start, sales_threshold, playbook
`;

export const SCHEMA_COLUMNS_SQL = `
SELECT table_schema, table_name, column_name, data_type, is_nullable, ordinal_position
FROM information_schema.columns
WHERE (table_schema, table_name) IN (
  ('staging', 'flat_sales'),
  ('staging', 'flat_sales_1nf'),
  ('normalization_2nf', 'orders_2nf'),
  ('normalization_2nf', 'products_2nf'),
  ('normalization_2nf', 'order_items_2nf'),
  ('public', 'suppliers'),
  ('public', 'categories'),
  ('public', 'products'),
  ('public', 'purchase_orders'),
  ('public', 'purchase_order_items')
)
ORDER BY table_schema, table_name, ordinal_position`;

/** Catalog metadata only. */
export const SCHEMA_KEYS_SQL = `
SELECT tc.table_schema, tc.table_name, tc.constraint_name, tc.constraint_type,
       ARRAY(
         SELECT key_column.column_name
         FROM information_schema.key_column_usage AS key_column
         WHERE key_column.table_schema = tc.table_schema
           AND key_column.table_name = tc.table_name
           AND key_column.constraint_schema = tc.constraint_schema
           AND key_column.constraint_name = tc.constraint_name
         ORDER BY key_column.ordinal_position
       ) AS columns,
       max(reference.table_schema) AS referenced_schema,
       max(reference.table_name) AS referenced_table
FROM information_schema.table_constraints AS tc
LEFT JOIN information_schema.constraint_column_usage AS reference
  ON reference.constraint_schema = tc.constraint_schema
 AND reference.constraint_name = tc.constraint_name
WHERE tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE')
  AND (tc.table_schema, tc.table_name) IN (
    ('staging', 'flat_sales'),
    ('staging', 'flat_sales_1nf'),
    ('normalization_2nf', 'orders_2nf'),
    ('normalization_2nf', 'products_2nf'),
    ('normalization_2nf', 'order_items_2nf'),
    ('public', 'suppliers'),
    ('public', 'categories'),
    ('public', 'products'),
    ('public', 'purchase_orders'),
    ('public', 'purchase_order_items')
  )
GROUP BY tc.table_schema, tc.table_name, tc.constraint_schema,
         tc.constraint_name, tc.constraint_type
ORDER BY tc.table_schema, tc.table_name, tc.constraint_type, tc.constraint_name`;

export interface ScopedStatement {
  readonly name: string;
  readonly sql: string;
}

/** Used by the query check: every one of these must filter by org_id. */
export function tenantScopedStatements(): ScopedStatement[] {
  const statements: ScopedStatement[] = [
    { name: "list_orders", sql: LIST_ORDERS_SQL },
    { name: "summary_by_month", sql: SUMMARY_BY_MONTH_SQL },
    { name: "summary_by_product", sql: SUMMARY_BY_PRODUCT_SQL },
    { name: "summary_by_supplier", sql: SUMMARY_BY_SUPPLIER_SQL },
    { name: "customer_by_id", sql: SUPPLIER_BY_ID_SQL },
    { name: "products_by_ids", sql: PRODUCTS_BY_IDS_SQL },
    { name: "search_policy_passages", sql: SEARCH_POLICY_PASSAGES_SQL },
    { name: "find_products", sql: FIND_PRODUCTS_SQL },
    { name: "flat_source", sql: FLAT_SOURCE },
    { name: "normalized_source", sql: NORMALIZED_SOURCE },
  ];

  for (const [question, report] of Object.entries(REPORT_SQL)) {
    statements.push({ name: `flat:${question}`, sql: `${FLAT_SOURCE}\n${report}` });
    statements.push({ name: `normalized:${question}`, sql: `${NORMALIZED_SOURCE}\n${report}` });
  }

  return statements;
}

/**
 * Step 08 semantic search statements.
 *
 * Cosine distance operator `<=>` (pgvector). Similarity = 1 - distance.
 * $1 org, $2 query embedding (vector literal text cast to vector),
 * $3 similarity threshold (0..1), $4 limit.
 */
export const SEARCH_POLICY_PASSAGES_SQL = `
SELECT
  pp.id AS passage_id,
  pp.document_id,
  pd.title AS document_title,
  pp.line,
  pp.content,
  1 - (pp.embedding <=> $2::vector) AS similarity
FROM public.policy_passages AS pp
JOIN public.policy_documents AS pd
  ON pd.org_id = pp.org_id AND pd.id = pp.document_id
WHERE pp.org_id = $1
  AND pp.embedding IS NOT NULL
  AND (1 - (pp.embedding <=> $2::vector)) >= $3
ORDER BY pp.embedding <=> $2::vector
LIMIT $4
`;

/** $1 org, $2 query embedding, $3 limit. */
export const FIND_PRODUCTS_SQL = `
SELECT
  product_id,
  name,
  catalog_price,
  description,
  1 - (description_embedding <=> $2::vector) AS similarity
FROM public.products
WHERE org_id = $1
  AND description_embedding IS NOT NULL
ORDER BY description_embedding <=> $2::vector
LIMIT $3
`;

/** $1 org, $2 document id, $3 title, $4 content. */
export const UPSERT_POLICY_DOCUMENT_SQL = `
INSERT INTO public.policy_documents (id, org_id, title, content, updated_at)
VALUES ($2, $1, $3, $4, now())
ON CONFLICT (id) DO UPDATE
  SET title = EXCLUDED.title,
      content = EXCLUDED.content,
      updated_at = now()
RETURNING id, title
`;

/** $1 org, $2 passage id, $3 document id, $4 line, $5 content, $6 embedding (vector). */
export const INSERT_POLICY_PASSAGE_SQL = `
INSERT INTO public.policy_passages (id, org_id, document_id, line, content, embedding)
VALUES ($2, $1, $3, $4, $5, $6::vector)
`;

/** $1 org, $2 document id. */
export const DELETE_POLICY_PASSAGES_BY_DOCUMENT_SQL = `
DELETE FROM public.policy_passages
WHERE org_id = $1 AND document_id = $2
`;

/** $1 org, $2 document id. */
export const DELETE_POLICY_DOCUMENT_SQL = `
DELETE FROM public.policy_documents
WHERE org_id = $1 AND id = $2
`;

/** $1 org, $2 document id. */
export const POLICY_DOCUMENT_BY_ID_SQL = `
SELECT id, title
FROM public.policy_documents
WHERE org_id = $1 AND id = $2
`;

/** $1 import_id, $2 org, $3 user_id, $4 total_rows. */
export const INSERT_IMPORT_SQL = `
INSERT INTO public.imports (import_id, org_id, user_id, status, total_rows)
VALUES ($1, $2, $3, 'queued', $4)
`;

/** $1 import_id, $2 org, $3 row_number. Idempotent. */
export const INSERT_IMPORT_ROW_SQL = `
INSERT INTO public.import_rows (import_id, org_id, row_number, status)
VALUES ($1, $2, $3, 'pending')
ON CONFLICT (import_id, row_number) DO NOTHING
`;

/** $1 import_id, $2 org. */
export const SELECT_IMPORT_SQL = `
SELECT import_id, org_id, user_id, status, total_rows, rows_done, rows_failed, refused_reason, created_at, updated_at
FROM public.imports
WHERE import_id = $1 AND org_id = $2
`;

/** $1 status, $2 refused_reason, $3 import_id, $4 org. */
export const UPDATE_IMPORT_STATUS_SQL = `
UPDATE public.imports
SET status = $1, refused_reason = $2, updated_at = now()
WHERE import_id = $3 AND org_id = $4
`;

/** $1 rows_done increment, $2 rows_failed increment, $3 import_id, $4 org. */
export const INCREMENT_IMPORT_COUNTS_SQL = `
UPDATE public.imports
SET rows_done = rows_done + $1, rows_failed = rows_failed + $2, updated_at = now()
WHERE import_id = $3 AND org_id = $4
`;

/** $1 import_id, $2 org, $3 row_number, $4 order_id. */
export const MARK_IMPORT_ROW_DONE_SQL = `
UPDATE public.import_rows
SET status = 'done', order_id = $4, failure_reason = NULL, updated_at = now()
WHERE import_id = $1 AND org_id = $2 AND row_number = $3
`;

/** $1 import_id, $2 org, $3 row_number, $4 reason. */
export const MARK_IMPORT_ROW_FAILED_SQL = `
UPDATE public.import_rows
SET status = 'failed', failure_reason = $4, updated_at = now()
WHERE import_id = $1 AND org_id = $2 AND row_number = $3
`;

/** $1 import_id, $2 org, $3 row_number. Check if already done. */
export const SELECT_IMPORT_ROW_STATUS_SQL = `
SELECT status FROM public.import_rows
WHERE import_id = $1 AND org_id = $2 AND row_number = $3
`;

/** $1 import_id, $2 org. Failed rows with reasons. */
export const SELECT_FAILED_IMPORT_ROWS_SQL = `
SELECT row_number, failure_reason
FROM public.import_rows
WHERE import_id = $1 AND org_id = $2 AND status = 'failed'
ORDER BY row_number
LIMIT 50
`;

/** $1 org. List recent imports for the company. */
export const LIST_IMPORTS_SQL = `
SELECT import_id, status, total_rows, rows_done, rows_failed, refused_reason, created_at, updated_at
FROM public.imports
WHERE org_id = $1
ORDER BY created_at DESC
LIMIT 20
`;

/** Step 13: reports. $1 report_id, $2 org, $3 user, $4 year. */
export const INSERT_REPORT_SQL = `
INSERT INTO public.reports (report_id, org_id, user_id, year, status)
VALUES ($1, $2, $3, $4, 'running')
ON CONFLICT (org_id, report_id) DO NOTHING
`;

/** $1 report_id, $2 org. */
export const SELECT_REPORT_SQL = `
SELECT report_id, org_id, user_id, year, status, summary, created_at, updated_at
FROM public.reports
WHERE report_id = $1 AND org_id = $2
`;

/** $1 status, $2 summary (jsonb), $3 report_id, $4 org. */
export const UPDATE_REPORT_STATUS_SQL = `
UPDATE public.reports
SET status = $1, summary = $2, updated_at = now()
WHERE report_id = $3 AND org_id = $4
`;

/** $1 org. */
export const LIST_REPORTS_SQL = `
SELECT report_id, org_id, user_id, year, status, created_at, updated_at
FROM public.reports
WHERE org_id = $1
ORDER BY created_at DESC
LIMIT 20
`;

/** Step 15 events: $1 id, $2 org, $3 event_type, $4 payload (json). */
export const INSERT_EVENT_OUTBOX_SQL = `
INSERT INTO public.events_outbox (id, org_id, event_type, payload)
VALUES ($1, $2, $3, $4::jsonb)
ON CONFLICT (id) DO NOTHING
RETURNING id
`;

/** Step 15 events: $1 org, $2 limit. */
export const LIST_RECENT_EVENTS_SQL = `
SELECT id, org_id, event_type, payload, created_at, published_at
FROM public.events_outbox
WHERE org_id = $1
ORDER BY created_at DESC
LIMIT $2
`;

/** Stock ledger: $1 org. List on-hand quantity per product. */
export const LIST_STOCK_LEVELS_SQL = `
SELECT sl.product_id,
       p.name AS product_name,
       sl.on_hand,
       sl.updated_at
FROM public.stock_ledger AS sl
JOIN public.products AS p
  ON p.org_id = sl.org_id AND p.product_id = sl.product_id
WHERE sl.org_id = $1
ORDER BY p.name, sl.product_id
`;

/** Stock ledger: $1 org, $2 product id. */
export const SELECT_STOCK_LEVEL_SQL = `
SELECT on_hand
FROM public.stock_ledger
WHERE org_id = $1 AND product_id = $2
`;

/** Stock ledger upsert: $1 org, $2 product id, $3 quantity delta. */
export const UPSERT_STOCK_LEVEL_SQL = `
INSERT INTO public.stock_ledger (org_id, product_id, on_hand, updated_at)
VALUES ($1, $2, $3, now())
ON CONFLICT (org_id, product_id) DO UPDATE
  SET on_hand = public.stock_ledger.on_hand + EXCLUDED.on_hand,
      updated_at = now()
RETURNING on_hand
`;

/** Receiving log insert: $1 org, $2 product id, $3 supplier id, $4 quantity, $5 received by, $6 note. */
export const INSERT_RECEIVING_LOG_SQL = `
INSERT INTO public.receiving_log (org_id, product_id, supplier_id, quantity, received_by, note)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING id, received_at
`;
