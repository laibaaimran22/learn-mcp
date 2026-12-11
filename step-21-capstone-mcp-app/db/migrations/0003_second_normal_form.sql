CREATE SCHEMA normalization_2nf;

CREATE TABLE normalization_2nf.orders_2nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  supplier_id text NOT NULL,
  supplier_name text NOT NULL,
  supplier_email text NOT NULL,
  supplier_city text NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE normalization_2nf.products_2nf (
  org_id text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  category_id text NOT NULL,
  category_name text NOT NULL,
  catalog_price numeric(10, 2) NOT NULL CHECK (catalog_price >= 0),
  PRIMARY KEY (org_id, product_id)
);

CREATE TABLE normalization_2nf.order_items_2nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  line_number integer NOT NULL CHECK (line_number > 0),
  product_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_number),
  FOREIGN KEY (org_id, order_id)
    REFERENCES normalization_2nf.orders_2nf (org_id, order_id),
  FOREIGN KEY (org_id, product_id)
    REFERENCES normalization_2nf.products_2nf (org_id, product_id)
);

INSERT INTO normalization_2nf.orders_2nf (
  org_id, order_id, order_date, supplier_id,
  supplier_name, supplier_email, supplier_city
)
SELECT DISTINCT ON (org_id, source_order_id)
  org_id, source_order_id, order_date, supplier_id,
  supplier_name, supplier_email, supplier_city
FROM staging.flat_sales_1nf
ORDER BY org_id, source_order_id, order_date, line_number;

INSERT INTO normalization_2nf.products_2nf (
  org_id, product_id, product_name, category_id, category_name, catalog_price
)
SELECT DISTINCT ON (org_id, product_id)
  org_id, product_id, product_name, category_id, category_name, unit_price
FROM staging.flat_sales_1nf
ORDER BY org_id, product_id, order_date DESC, source_order_id DESC, line_number DESC;

INSERT INTO normalization_2nf.order_items_2nf (
  org_id, order_id, line_number, product_id, quantity, unit_price
)
SELECT org_id, source_order_id, line_number, product_id, quantity, unit_price
FROM staging.flat_sales_1nf;
