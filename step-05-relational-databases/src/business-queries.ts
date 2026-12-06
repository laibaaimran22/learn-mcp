import type { DatabaseClient, DatabaseRow } from "./database";

export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "sales_by_city",
  "orders_by_month",
  "average_order_value",
  "repeat_customers",
  "largest_orders",
  "units_sold_by_month",
] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];
export type DataDesign = "flat" | "normalized";

const FLAT_SOURCE = `
WITH raw_sales AS (
  SELECT
    f.org_id,
    f.source_order_id AS order_id,
    f.order_date,
    f.customer_id,
    f.customer_name,
    f.customer_email,
    f.customer_city,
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
    raw.customer_id,
    raw.customer_name,
    raw.customer_email,
    raw.customer_city,
    raw.product_ids[item.position] AS product_id,
    raw.product_names[item.position] AS product_name,
    raw.category_ids[item.position] AS category_id,
    raw.category_names[item.position] AS category_name,
    raw.unit_prices[item.position]::numeric(10, 2) AS unit_price,
    raw.quantities[item.position]::integer AS quantity
  FROM raw_sales AS raw
  CROSS JOIN LATERAL generate_subscripts(raw.product_ids, 1) AS item(position)
)`;

const NORMALIZED_SOURCE = `
WITH sales AS (
  SELECT
    o.org_id,
    o.order_id,
    o.order_date,
    c.customer_id,
    c.name AS customer_name,
    c.email AS customer_email,
    c.city AS customer_city,
    p.product_id,
    p.name AS product_name,
    category.category_id,
    category.name AS category_name,
    item.unit_price,
    item.quantity
  FROM public.orders AS o
  JOIN public.order_items AS item
    ON item.org_id = o.org_id AND item.order_id = o.order_id
  JOIN public.customers AS c
    ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  JOIN public.products AS p
    ON p.org_id = item.org_id AND p.product_id = item.product_id
  JOIN public.categories AS category
    ON category.org_id = p.org_id AND category.category_id = p.category_id
  WHERE o.org_id = $1
)`;

const REPORTS: Record<BusinessQuestion, string> = {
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
SELECT customer_id, customer_name, customer_email,
       round(sum(unit_price * quantity), 2) AS revenue
FROM sales
GROUP BY customer_id, customer_name, customer_email
ORDER BY revenue DESC, customer_name
LIMIT 5`,
  revenue_by_category: `
SELECT category_id, category_name,
       round(sum(unit_price * quantity), 2) AS revenue
FROM sales
GROUP BY category_id, category_name
ORDER BY revenue DESC, category_name`,
  sales_by_city: `
SELECT customer_city AS city,
       round(sum(unit_price * quantity), 2) AS revenue
FROM sales
GROUP BY customer_city
ORDER BY revenue DESC, city`,
  orders_by_month: `
SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
       count(DISTINCT order_id)::integer AS order_count
FROM sales
GROUP BY 1
ORDER BY 1`,
  average_order_value: `
WITH order_totals AS (
  SELECT order_id, date_trunc('month', order_date) AS order_month,
         sum(unit_price * quantity) AS order_total
  FROM sales
  GROUP BY order_id, date_trunc('month', order_date)
)
SELECT to_char(order_month, 'YYYY-MM') AS month,
       round(avg(order_total), 2) AS average_order_value,
       count(*)::integer AS order_count
FROM order_totals
GROUP BY order_month
ORDER BY order_month`,
  repeat_customers: `
SELECT count(*)::integer AS repeat_customers
FROM (
  SELECT customer_id
  FROM sales
  GROUP BY customer_id
  HAVING count(DISTINCT order_id) > 1
) AS repeat_buyers`,
  largest_orders: `
SELECT order_id, order_date, customer_name,
       round(sum(unit_price * quantity), 2) AS order_total
FROM sales
GROUP BY order_id, order_date, customer_name
ORDER BY order_total DESC, order_date, order_id
LIMIT 5`,
  units_sold_by_month: `
SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
       sum(quantity)::integer AS units_sold
FROM sales
GROUP BY 1
ORDER BY 1`,
};

export function buildBusinessQuery(
  question: BusinessQuestion,
  design: DataDesign,
): string {
  const source = design === "flat" ? FLAT_SOURCE : NORMALIZED_SOURCE;
  return `${source}\n${REPORTS[question]}`;
}

export async function answerBusinessQuestion(
  database: DatabaseClient,
  question: BusinessQuestion,
  organizationId: string,
): Promise<DatabaseRow[]> {
  return database.query(buildBusinessQuery(question, "normalized"), [organizationId]);
}

const DESIGN_NOTES = [
  "The flat staging table repeats customer contact details and category names on each row, so edits can leave inconsistent copies.",
  "The demo source deliberately records customer cus-001 in Lahore on two rows and Karachi on later rows; the normalized customer keeps the latest city, so sales_by_city exposes the correction.",
  "The normalized design stores customer, product, and category facts once per company; composite company-scoped foreign keys keep related rows in the same tenant.",
  "Order-item unit_price is intentionally retained as the price charged at the time of sale, rather than replaced by the product's current catalog price.",
];

function canonicalRows(rows: DatabaseRow[]): string {
  return JSON.stringify(
    rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).sort(([left], [right]) => left.localeCompare(right)),
      ),
    ),
  );
}

export async function compareDesigns(
  database: DatabaseClient,
  question: BusinessQuestion,
  organizationId: string,
): Promise<{
  flat: DatabaseRow[];
  normalized: DatabaseRow[];
  resultsMatch: boolean;
  designNotes: string[];
}> {
  const [flat, normalized] = await Promise.all([
    database.query(buildBusinessQuery(question, "flat"), [organizationId]),
    database.query(buildBusinessQuery(question, "normalized"), [organizationId]),
  ]);

  return {
    flat,
    normalized,
    resultsMatch: canonicalRows(flat) === canonicalRows(normalized),
    designNotes: DESIGN_NOTES,
  };
}
