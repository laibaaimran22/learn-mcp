CREATE TABLE public.customers (
  org_id text NOT NULL,
  customer_id text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) > 0),
  email text NOT NULL CHECK (length(trim(email)) > 0),
  city text NOT NULL CHECK (length(trim(city)) > 0),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE public.categories (
  org_id text NOT NULL,
  category_id text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) > 0),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE public.products (
  org_id text NOT NULL,
  product_id text NOT NULL,
  category_id text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) > 0),
  catalog_price numeric(10, 2) NOT NULL CHECK (catalog_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id)
    REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE public.orders (
  org_id text NOT NULL,
  order_id text NOT NULL,
  customer_id text NOT NULL,
  order_date date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id)
    REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE public.order_items (
  org_id text NOT NULL,
  order_id text NOT NULL,
  line_number integer NOT NULL CHECK (line_number > 0),
  product_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_number),
  FOREIGN KEY (org_id, order_id)
    REFERENCES public.orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id)
    REFERENCES public.products (org_id, product_id)
);

INSERT INTO public.customers (org_id, customer_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_id)
  org_id, customer_id, customer_name, customer_email, customer_city
FROM normalization_2nf.orders_2nf
ORDER BY org_id, customer_id, order_date DESC, order_id DESC;

INSERT INTO public.categories (org_id, category_id, name)
SELECT DISTINCT org_id, category_id, category_name
FROM normalization_2nf.products_2nf;

INSERT INTO public.products (org_id, product_id, category_id, name, catalog_price)
SELECT org_id, product_id, category_id, product_name, catalog_price
FROM normalization_2nf.products_2nf;

INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
SELECT org_id, order_id, customer_id, order_date
FROM normalization_2nf.orders_2nf;

INSERT INTO public.order_items (
  org_id, order_id, line_number, product_id, quantity, unit_price
)
SELECT org_id, order_id, line_number, product_id, quantity, unit_price
FROM normalization_2nf.order_items_2nf;
