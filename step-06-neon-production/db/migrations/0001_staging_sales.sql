CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  org_id text NOT NULL,
  source_row_id text NOT NULL,
  source_order_id text NOT NULL,
  order_date date NOT NULL,
  customer_id text NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_ids text NOT NULL,
  product_names text NOT NULL,
  category_ids text NOT NULL,
  category_names text NOT NULL,
  unit_prices text NOT NULL,
  quantities text NOT NULL,
  PRIMARY KEY (org_id, source_row_id),
  CHECK (cardinality(string_to_array(product_ids, '|')) > 0),
  CHECK (
    cardinality(string_to_array(product_ids, '|')) =
    cardinality(string_to_array(product_names, '|'))
  ),
  CHECK (
    cardinality(string_to_array(product_ids, '|')) =
    cardinality(string_to_array(category_ids, '|'))
  ),
  CHECK (
    cardinality(string_to_array(product_ids, '|')) =
    cardinality(string_to_array(category_names, '|'))
  ),
  CHECK (
    cardinality(string_to_array(product_ids, '|')) =
    cardinality(string_to_array(unit_prices, '|'))
  ),
  CHECK (
    cardinality(string_to_array(product_ids, '|')) =
    cardinality(string_to_array(quantities, '|'))
  )
);

WITH source_orders AS (
  SELECT
    order_number,
    ('ord-' || lpad(order_number::text, 3, '0')) AS source_order_id,
    date '2025-01-02' + ((order_number - 1) * 3) AS order_date,
    (ARRAY['cus-001', 'cus-002', 'cus-003', 'cus-004', 'cus-005', 'cus-006'])
      [((order_number - 1) % 6) + 1] AS customer_id
  FROM generate_series(1, 120) AS generated(order_number)
),
messy_rows AS (
  SELECT
    order_number,
    source_order_id,
    order_date,
    customer_id,
    CASE customer_id
      WHEN 'cus-001' THEN 'Amina Traders'
      WHEN 'cus-002' THEN 'Crescent Stores'
      WHEN 'cus-003' THEN 'Dawn Wholesale'
      WHEN 'cus-004' THEN 'Eastside Market'
      WHEN 'cus-005' THEN 'Fresh Fields'
      ELSE 'Green Basket'
    END AS customer_name,
    customer_id || '@example.test' AS customer_email,
    CASE
      WHEN order_number IN (13, 25) THEN 'Lahore'
      WHEN customer_id = 'cus-001' THEN 'Karachi'
      WHEN customer_id = 'cus-002' THEN 'Lahore'
      WHEN customer_id = 'cus-003' THEN 'Islamabad'
      WHEN customer_id = 'cus-004' THEN 'Peshawar'
      WHEN customer_id = 'cus-005' THEN 'Multan'
      ELSE 'Faisalabad'
    END AS customer_city,
    CASE
      WHEN order_number IN (4, 13, 22, 31) THEN
        CASE order_number
          WHEN 4 THEN ARRAY['prod-rice', 'prod-oil']
          WHEN 13 THEN ARRAY['prod-coffee', 'prod-tea']
          WHEN 22 THEN ARRAY['prod-beans', 'prod-sugar']
          ELSE ARRAY['prod-flour', 'prod-sauce']
        END
      ELSE ARRAY[(ARRAY[
        'prod-rice', 'prod-oil', 'prod-beans', 'prod-coffee',
        'prod-tea', 'prod-sugar', 'prod-flour', 'prod-sauce'
      ])[((order_number - 1) % 8) + 1]]
    END AS product_ids,
    CASE
      WHEN order_number IN (4, 13, 22, 31) THEN
        CASE order_number
          WHEN 4 THEN ARRAY['Basmati Rice', 'Sunflower Oil']
          WHEN 13 THEN ARRAY['Ground Coffee', 'Black Tea']
          WHEN 22 THEN ARRAY['Red Beans', 'Brown Sugar']
          ELSE ARRAY['Whole Wheat Flour', 'Tomato Sauce']
        END
      ELSE ARRAY[(ARRAY[
        'Basmati Rice', 'Sunflower Oil', 'Red Beans', 'Ground Coffee',
        'Black Tea', 'Brown Sugar', 'Whole Wheat Flour', 'Tomato Sauce'
      ])[((order_number - 1) % 8) + 1]]
    END AS product_names,
    CASE
      WHEN order_number IN (4, 13, 22, 31) THEN
        CASE order_number
          WHEN 4 THEN ARRAY['cat-staples', 'cat-staples']
          WHEN 13 THEN ARRAY['cat-beverages', 'cat-beverages']
          WHEN 22 THEN ARRAY['cat-staples', 'cat-staples']
          ELSE ARRAY['cat-staples', 'cat-pantry']
        END
      ELSE ARRAY[(ARRAY[
        'cat-staples', 'cat-staples', 'cat-staples', 'cat-beverages',
        'cat-beverages', 'cat-staples', 'cat-staples', 'cat-pantry'
      ])[((order_number - 1) % 8) + 1]]
    END AS category_ids,
    CASE
      WHEN order_number IN (4, 13, 22, 31) THEN
        CASE order_number
          WHEN 4 THEN ARRAY['Staples', 'Staples']
          WHEN 13 THEN ARRAY['Beverages', 'Beverages']
          WHEN 22 THEN ARRAY['Staples', 'Staples']
          ELSE ARRAY['Staples', 'Pantry']
        END
      ELSE ARRAY[(ARRAY[
        'Staples', 'Staples', 'Staples', 'Beverages',
        'Beverages', 'Staples', 'Staples', 'Pantry'
      ])[((order_number - 1) % 8) + 1]]
    END AS category_names,
    CASE
      WHEN order_number IN (4, 13, 22, 31) THEN
        CASE order_number
          WHEN 4 THEN ARRAY['250.00', '640.00']
          WHEN 13 THEN ARRAY['1250.00', '380.00']
          WHEN 22 THEN ARRAY['720.00', '410.00']
          ELSE ARRAY['560.00', '290.00']
        END
      ELSE ARRAY[(ARRAY[
        '250.00', '640.00', '720.00', '1250.00',
        '380.00', '410.00', '560.00', '290.00'
      ])[((order_number - 1) % 8) + 1]]
    END AS unit_prices,
    CASE
      WHEN order_number IN (4, 13, 22, 31) THEN
        CASE order_number
          WHEN 4 THEN ARRAY['2', '1']
          WHEN 13 THEN ARRAY['1', '3']
          WHEN 22 THEN ARRAY['2', '2']
          ELSE ARRAY['3', '1']
        END
      ELSE ARRAY[((order_number % 5) + 1)::text]
    END AS quantities
  FROM source_orders
)
INSERT INTO staging.flat_sales (
  org_id, source_row_id, source_order_id, order_date,
  customer_id, customer_name, customer_email, customer_city,
  product_ids, product_names, category_ids, category_names,
  unit_prices, quantities
)
SELECT
  'demo-stockroom',
  'source-' || lpad(order_number::text, 3, '0'),
  source_order_id,
  order_date,
  customer_id,
  customer_name,
  customer_email,
  customer_city,
  array_to_string(product_ids, '|'),
  array_to_string(product_names, '|'),
  array_to_string(category_ids, '|'),
  array_to_string(category_names, '|'),
  array_to_string(unit_prices, '|'),
  array_to_string(quantities, '|')
FROM messy_rows;
