import { Client } from "pg";

/**
 * Copies the demo company's sales data into the signed-in company.
 *
 * Two transactions, because one transaction can only carry one tenant and
 * FORCE ROW LEVEL SECURITY hides every other company's rows even from the
 * owner: first read as demo-stockroom, then write as the target company.
 *
 * Idempotent: ON CONFLICT DO NOTHING, so re-running is safe.
 */
// `--production` targets the production branch; the default is step-07-dev.
const production = process.argv.includes("--production");
const staging = process.argv.includes("--staging");
const connectionString = production
  ? process.env.PRODUCTION_MIGRATION_DATABASE_URL
  : staging
    ? process.env.STAGING_MIGRATION_DATABASE_URL
    : process.env.MIGRATION_DATABASE_URL;
if (!connectionString?.trim()) {
  throw new Error(
    production
      ? "PRODUCTION_MIGRATION_DATABASE_URL is required to seed the production branch."
      : staging
        ? "STAGING_MIGRATION_DATABASE_URL is required to seed the staging branch."
        : "MIGRATION_DATABASE_URL is required to seed the Neon database.",
  );
}

const organizationId = process.argv.slice(2).find((argument) => !argument.startsWith("--"))?.trim();
if (!organizationId || organizationId.length > 200) {
  throw new Error("Pass the signed-in company's organization ID: npm run db:seed -- <org-id>");
}
if (organizationId === "demo-stockroom") {
  throw new Error("Choose your own company ID, not the demo seed company.");
}

const DEMO_ORG = "demo-stockroom";

// Parents before children, so foreign keys are satisfied.
const TABLES = [
  "staging.flat_sales",
  "staging.flat_sales_1nf",
  "normalization_2nf.orders_2nf",
  "normalization_2nf.products_2nf",
  "normalization_2nf.order_items_2nf",
  "public.suppliers",
  "public.categories",
  "public.products",
  "public.purchase_orders",
  "public.purchase_order_items",
];

const client = new Client({ connectionString });
await client.connect();

async function inTenant(tenant, work) {
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    const result = await work();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Already aborted.
    }
    throw error;
  }
}

try {
  // Phase 1: read the demo rows with the demo tenant set.
  const snapshot = await inTenant(DEMO_ORG, async () => {
    const tables = [];
    for (const table of TABLES) {
      const result = await client.query(`SELECT * FROM ${table} WHERE org_id = $1`, [DEMO_ORG]);
      if (result.rows.length === 0) continue;
      tables.push({
        table,
        columns: result.fields.map((field) => field.name).filter((name) => name !== "org_id"),
        rows: result.rows,
      });
    }
    return tables;
  });

  // Phase 2: write them under the target company, in the same table order.
  const inserted = await inTenant(organizationId, async () => {
    let count = 0;
    for (const { table, columns, rows } of snapshot) {
      const columnList = ["org_id", ...columns].join(", ");
      const placeholders = ["$1", ...columns.map((_, index) => `$${index + 2}`)].join(", ");
      for (const row of rows) {
        const result = await client.query(
          `INSERT INTO ${table} (${columnList}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`,
          [organizationId, ...columns.map((column) => row[column])],
        );
        count += result.rowCount ?? 0;
      }
    }
    return count;
  });

  console.log(`Copied demo sales data into the selected company (${inserted} new rows).`);
} finally {
  await client.end().catch(() => {});
}
