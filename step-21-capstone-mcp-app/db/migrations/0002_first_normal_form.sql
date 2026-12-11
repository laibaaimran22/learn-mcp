CREATE TABLE staging.flat_sales_1nf (
  org_id text NOT NULL,
  source_order_id text NOT NULL,
  line_number integer NOT NULL CHECK (line_number > 0),
  source_row_id text NOT NULL,
  order_date date NOT NULL,
  supplier_id text NOT NULL,
  supplier_name text NOT NULL,
  supplier_email text NOT NULL,
  supplier_city text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  category_id text NOT NULL,
  category_name text NOT NULL,
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, source_order_id, line_number),
  UNIQUE (org_id, source_row_id, line_number)
);

WITH parsed AS (
  SELECT
    source.*,
    string_to_array(product_ids, '|') AS product_id_values,
    string_to_array(product_names, '|') AS product_name_values,
    string_to_array(category_ids, '|') AS category_id_values,
    string_to_array(category_names, '|') AS category_name_values,
    string_to_array(unit_prices, '|') AS unit_price_values,
    string_to_array(quantities, '|') AS quantity_values
  FROM staging.flat_sales AS source
),
expanded AS (
  SELECT parsed.*, item.position
  FROM parsed
  CROSS JOIN LATERAL generate_subscripts(parsed.product_id_values, 1)
    AS item(position)
)
INSERT INTO staging.flat_sales_1nf (
  org_id, source_order_id, line_number, source_row_id, order_date,
  supplier_id, supplier_name, supplier_email, supplier_city,
  product_id, product_name, category_id, category_name, unit_price, quantity
)
SELECT
  org_id,
  source_order_id,
  position,
  source_row_id,
  order_date,
  supplier_id,
  supplier_name,
  supplier_email,
  supplier_city,
  product_id_values[position],
  product_name_values[position],
  category_id_values[position],
  category_name_values[position],
  unit_price_values[position]::numeric(10, 2),
  quantity_values[position]::integer
FROM expanded;
