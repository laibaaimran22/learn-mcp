import { Pool } from "@neondatabase/serverless";

const connectionString = process.env.DATABASE_URL;
if (!connectionString?.trim()) {
  throw new Error("DATABASE_URL is required to seed the Neon database.");
}

const organizationId = process.argv[2]?.trim();
if (!organizationId || organizationId.length > 200) {
  throw new Error("Pass the signed-in company's organization ID: npm run db:seed -- <org-id>");
}
if (organizationId === "demo-stockroom") {
  throw new Error("Choose your own company ID, not the demo seed company.");
}

const pool = new Pool({ connectionString });
let client;
let transactionOpen = false;

try {
  client = await pool.connect();
  await client.query("BEGIN");
  transactionOpen = true;

  const copies = [
    `INSERT INTO staging.flat_sales (
       org_id, source_row_id, source_order_id, order_date,
       customer_id, customer_name, customer_email, customer_city,
       product_ids, product_names, category_ids, category_names, unit_prices, quantities
     )
     SELECT $1, source_row_id, source_order_id, order_date,
            customer_id, customer_name, customer_email, customer_city,
            product_ids, product_names, category_ids, category_names, unit_prices, quantities
     FROM staging.flat_sales WHERE org_id = $2
     ON CONFLICT (org_id, source_row_id) DO NOTHING`,
    `INSERT INTO staging.flat_sales_1nf (
       org_id, source_order_id, line_number, source_row_id, order_date,
       customer_id, customer_name, customer_email, customer_city,
       product_id, product_name, category_id, category_name, unit_price, quantity
     )
     SELECT $1, source_order_id, line_number, source_row_id, order_date,
            customer_id, customer_name, customer_email, customer_city,
            product_id, product_name, category_id, category_name, unit_price, quantity
     FROM staging.flat_sales_1nf WHERE org_id = $2
     ON CONFLICT (org_id, source_order_id, line_number) DO NOTHING`,
    `INSERT INTO normalization_2nf.orders_2nf (
       org_id, order_id, order_date, customer_id, customer_name, customer_email, customer_city
     )
     SELECT $1, order_id, order_date, customer_id, customer_name, customer_email, customer_city
     FROM normalization_2nf.orders_2nf WHERE org_id = $2
     ON CONFLICT (org_id, order_id) DO NOTHING`,
    `INSERT INTO normalization_2nf.products_2nf (
       org_id, product_id, product_name, category_id, category_name, catalog_price
     )
     SELECT $1, product_id, product_name, category_id, category_name, catalog_price
     FROM normalization_2nf.products_2nf WHERE org_id = $2
     ON CONFLICT (org_id, product_id) DO NOTHING`,
    `INSERT INTO normalization_2nf.order_items_2nf (
       org_id, order_id, line_number, product_id, quantity, unit_price
     )
     SELECT $1, order_id, line_number, product_id, quantity, unit_price
     FROM normalization_2nf.order_items_2nf WHERE org_id = $2
     ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
    `INSERT INTO public.customers (org_id, customer_id, name, email, city)
     SELECT $1, customer_id, name, email, city
     FROM public.customers WHERE org_id = $2
     ON CONFLICT (org_id, customer_id) DO NOTHING`,
    `INSERT INTO public.categories (org_id, category_id, name)
     SELECT $1, category_id, name
     FROM public.categories WHERE org_id = $2
     ON CONFLICT (org_id, category_id) DO NOTHING`,
    `INSERT INTO public.products (org_id, product_id, category_id, name, catalog_price)
     SELECT $1, product_id, category_id, name, catalog_price
     FROM public.products WHERE org_id = $2
     ON CONFLICT (org_id, product_id) DO NOTHING`,
    `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
     SELECT $1, order_id, customer_id, order_date
     FROM public.orders WHERE org_id = $2
     ON CONFLICT (org_id, order_id) DO NOTHING`,
    `INSERT INTO public.order_items (
       org_id, order_id, line_number, product_id, quantity, unit_price
     )
     SELECT $1, order_id, line_number, product_id, quantity, unit_price
     FROM public.order_items WHERE org_id = $2
     ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
  ];

  let insertedRows = 0;
  for (const statement of copies) {
    const result = await client.query(statement, [organizationId, "demo-stockroom"]);
    insertedRows += result.rowCount ?? 0;
  }

  await client.query("COMMIT");
  transactionOpen = false;
  console.log(`Copied demo sales data into the selected company (${insertedRows} new rows).`);
} catch (error) {
  if (transactionOpen) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Could not roll back the seed transaction.", rollbackError);
    }
  }
  throw error;
} finally {
  client?.release();
  await pool.end();
}
