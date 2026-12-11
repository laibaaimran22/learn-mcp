import { Client } from "pg";

/**
 * The Step 07 data matrix (book lesson 19.12), plus the privilege checks.
 *
 * Runs against the DEV branch only, as two roles:
 *   - the owner (MIGRATION_DATABASE_URL) creates the test companies and counts rows
 *   - the connector (the Hyperdrive local connection string) is the role the
 *     Worker uses, and the one every isolation assertion is made with
 *
 * Exits non-zero on the first failing check so a scripted run cannot be missed.
 * It prints counts and codes only, never a row.
 */
// `--staging` runs the same matrix against the staging branch, which is how
// staging proves tenant isolation before each production release.
const staging = process.argv.includes("--staging");
const ownerUrl = staging ? process.env.STAGING_MIGRATION_DATABASE_URL : process.env.MIGRATION_DATABASE_URL;
const connectorUrl = staging
  ? process.env.STAGING_CONNECTOR_DATABASE_URL
  : process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
const branch = staging ? "staging" : "dev";

if (!ownerUrl?.trim()) throw new Error(`${staging ? "STAGING_MIGRATION_DATABASE_URL" : "MIGRATION_DATABASE_URL"} is required.`);
if (!connectorUrl?.trim()) {
  throw new Error(
    staging
      ? "STAGING_CONNECTOR_DATABASE_URL is required (connector role, staging branch)."
      : "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE is required (connector role, dev branch).",
  );
}

const ORG_A = "rls-test-a";
const ORG_B = "rls-test-b";
const SCHEMAS = ["public", "staging", "normalization_2nf"];
const CONNECTOR = "stockroom_connector";

const TABLES = [
  "staging.flat_sales",
  "staging.flat_sales_1nf",
  "normalization_2nf.orders_2nf",
  "normalization_2nf.products_2nf",
  "normalization_2nf.order_items_2nf",
  "public.customers",
  "public.categories",
  "public.products",
  "public.orders",
  "public.order_items",
];

const failures = [];
let checks = 0;

function check(name, passed, detail = "") {
  checks += 1;
  if (passed) {
    console.log(`PASS  ${name}${detail ? ` (${detail})` : ""}`);
  } else {
    failures.push(name);
    console.log(`FAIL  ${name}${detail ? ` (${detail})` : ""}`);
  }
}

const owner = new Client({ connectionString: ownerUrl });
const connector = new Client({ connectionString: connectorUrl });
let ownerConnected = false;

async function asOwner(tenant, work) {
  await owner.query("BEGIN");
  try {
    if (tenant) await owner.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    const result = await work();
    await owner.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await owner.query("ROLLBACK");
    } catch {
      // Already aborted.
    }
    throw error;
  }
}

async function asTenant(tenant, work) {
  await connector.query("BEGIN");
  try {
    await connector.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    const result = await work();
    await connector.query("ROLLBACK");
    return result;
  } catch (error) {
    try {
      await connector.query("ROLLBACK");
    } catch {
      // Already aborted.
    }
    throw error;
  }
}

async function count(table, tenant) {
  const result = await asOwner(tenant, () =>
    owner.query(`SELECT count(*)::integer AS total FROM ${table} WHERE org_id = $1`, [tenant]),
  );
  return result.rows[0].total;
}

async function cleanup() {
  for (const tenant of [ORG_A, ORG_B]) {
    // Step 07's settings table is keyed by organization_id, not org_id.
    await asOwner(tenant, () =>
      owner.query("DELETE FROM public.company_settings WHERE organization_id = $1", [tenant]),
    ).catch(() => {});
    for (const table of [...TABLES].reverse()) {
      await asOwner(tenant, () =>
        owner.query(`DELETE FROM ${table} WHERE org_id = $1`, [tenant]),
      );
    }
  }
}

async function seed(tenant) {
  const suffix = tenant === ORG_A ? "a" : "b";
  await asOwner(tenant, async () => {
    await owner.query(
      `INSERT INTO public.categories (org_id, category_id, name) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [tenant, `cat-${suffix}`, `Category ${suffix.toUpperCase()}`],
    );
    await owner.query(
      `INSERT INTO public.customers (org_id, customer_id, name, email, city)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
      [tenant, `cus-${suffix}`, `Customer ${suffix.toUpperCase()}`, `${suffix}@example.test`, "Lahore"],
    );
    await owner.query(
      `INSERT INTO public.products (org_id, product_id, category_id, name, catalog_price)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
      [tenant, `prod-${suffix}`, `cat-${suffix}`, `Product ${suffix.toUpperCase()}`, "100.00"],
    );
    await owner.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [tenant, `ord-${suffix}`, `cus-${suffix}`, "2025-03-01"],
    );
    await owner.query(
      `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
       VALUES ($1, $2, 1, $3, 2, $4) ON CONFLICT DO NOTHING`,
      [tenant, `ord-${suffix}`, `prod-${suffix}`, "100.00"],
    );
    await owner.query(
      `INSERT INTO staging.flat_sales (
         org_id, source_row_id, source_order_id, order_date, customer_id, customer_name,
         customer_email, customer_city, product_ids, product_names, category_ids,
         category_names, unit_prices, quantities
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT DO NOTHING`,
      [
        tenant, `src-${suffix}`, `ord-${suffix}`, "2025-03-01", `cus-${suffix}`,
        `Customer ${suffix.toUpperCase()}`, `${suffix}@example.test`, "Lahore",
        `prod-${suffix}`, `Product ${suffix.toUpperCase()}`, `cat-${suffix}`,
        `Category ${suffix.toUpperCase()}`, "100.00", "2",
      ],
    );
    // The normalized stages: populate them too, so "B rows still intact" is a
    // real assertion on a non-empty table and not a vacuous 0 = 0.
    await owner.query(
      `INSERT INTO staging.flat_sales_1nf (
         org_id, source_order_id, line_number, source_row_id, order_date, customer_id,
         customer_name, customer_email, customer_city, product_id, product_name,
         category_id, category_name, unit_price, quantity
       ) VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT DO NOTHING`,
      [
        tenant, `ord-${suffix}`, `src-${suffix}`, "2025-03-01", `cus-${suffix}`,
        `Customer ${suffix.toUpperCase()}`, `${suffix}@example.test`, "Lahore",
        `prod-${suffix}`, `Product ${suffix.toUpperCase()}`, `cat-${suffix}`,
        `Category ${suffix.toUpperCase()}`, "100.00", 2,
      ],
    );
    await owner.query(
      `INSERT INTO normalization_2nf.orders_2nf (
         org_id, order_id, order_date, customer_id, customer_name, customer_email, customer_city
       ) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [
        tenant, `ord-${suffix}`, "2025-03-01", `cus-${suffix}`,
        `Customer ${suffix.toUpperCase()}`, `${suffix}@example.test`, "Lahore",
      ],
    );
    await owner.query(
      `INSERT INTO normalization_2nf.products_2nf (
         org_id, product_id, product_name, category_id, category_name, catalog_price
       ) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [
        tenant, `prod-${suffix}`, `Product ${suffix.toUpperCase()}`, `cat-${suffix}`,
        `Category ${suffix.toUpperCase()}`, "100.00",
      ],
    );
    await owner.query(
      `INSERT INTO normalization_2nf.order_items_2nf (
         org_id, order_id, line_number, product_id, quantity, unit_price
       ) VALUES ($1,$2,1,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [tenant, `ord-${suffix}`, `prod-${suffix}`, 2, "100.00"],
    );
  });
}

try {
  await owner.connect();
  ownerConnected = true;
  await connector.connect();

  await cleanup();
  await seed(ORG_A);
  await seed(ORG_B);

  // 1. The connector role itself.
  const role = await owner.query(
    "SELECT rolbypassrls, rolcanlogin, rolsuper FROM pg_roles WHERE rolname = $1",
    [CONNECTOR],
  );
  check("connector role exists", role.rowCount === 1);
  check("connector has rolbypassrls = false", role.rows[0]?.rolbypassrls === false);
  check("connector can log in", role.rows[0]?.rolcanlogin === true);
  check("connector is not a superuser", role.rows[0]?.rolsuper === false);

  // 2. Privileges: least privilege, no DDL, no TRUNCATE.
  for (const schemaName of SCHEMAS) {
    const canCreate = await owner.query("SELECT has_schema_privilege($1, $2, 'CREATE') AS ok", [
      CONNECTOR,
      schemaName,
    ]);
    check(`no CREATE on schema ${schemaName}`, canCreate.rows[0].ok === false);
  }
  for (const table of TABLES) {
    for (const [privilege, expected] of [
      ["SELECT", true],
      ["INSERT", true],
      ["UPDATE", true],
      ["DELETE", true],
      ["TRUNCATE", false],
    ]) {
      const result = await owner.query("SELECT has_table_privilege($1, $2, $3) AS ok", [
        CONNECTOR,
        table,
        privilege,
      ]);
      check(`${privilege} ${expected ? "granted" : "revoked"} on ${table}`, result.rows[0].ok === expected);
    }
  }
  const ledger = await owner.query(
    "SELECT has_table_privilege($1, 'public.step06_schema_migrations', 'SELECT') AS ok",
    [CONNECTOR],
  ).catch(() => ({ rows: [{ ok: false }] }));
  check("migration ledger hidden from connector", ledger.rows[0].ok === false);

  // 3. Security definer functions and views (the gaps RLS does not close).
  const definer = await owner.query(
    `SELECT p.oid::regprocedure::text AS signature
     FROM pg_proc AS p
     JOIN pg_namespace AS n ON n.oid = p.pronamespace
     WHERE p.prosecdef
       AND n.nspname = ANY($1::text[])
       AND has_function_privilege($2, p.oid, 'EXECUTE')`,
    [SCHEMAS, CONNECTOR],
  );
  check("no reachable SECURITY DEFINER function", definer.rowCount === 0, definer.rows.map((row) => row.signature).join(", "));

  const views = await owner.query(
    `SELECT c.relname, c.relkind, coalesce(array_to_string(c.reloptions, ','), '') AS options
     FROM pg_class AS c
     JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = ANY($1::text[])
       AND c.relkind IN ('v', 'm')
       AND has_table_privilege($2, c.oid, 'SELECT')`,
    [SCHEMAS, CONNECTOR],
  );
  const unsafeViews = views.rows.filter(
    (view) => view.relkind === "m" || !String(view.options).includes("security_invoker=true"),
  );
  check("no unsafe view or materialized view", unsafeViews.length === 0, unsafeViews.map((view) => view.relname).join(", "));

  // 4. Fail closed: no tenant set means no rows, not every row.
  await connector.query("BEGIN");
  const unset = await connector.query("SELECT count(*)::integer AS total FROM public.orders");
  await connector.query("ROLLBACK");
  check("fails closed with no tenant set", unset.rows[0].total === 0);

  // 5. The matrix: company A against every table.
  for (const table of TABLES) {
    const ownRows = await count(table, ORG_A);
    const visible = await asTenant(ORG_A, () =>
      connector.query(`SELECT count(*)::integer AS total FROM ${table}`),
    );
    check(`A sees all of its own rows in ${table}`, visible.rows[0].total === ownRows, `${visible.rows[0].total}/${ownRows}`);

    const bRows = await count(table, ORG_B);
    const crossRead = await asTenant(ORG_A, () =>
      connector.query(`SELECT count(*)::integer AS total FROM ${table} WHERE org_id = $1`, [ORG_B]),
    );
    check(`A cannot read B in ${table}`, crossRead.rows[0].total === 0, `B owns ${bRows}`);
  }

  for (const table of TABLES) {
    const updated = await asTenant(ORG_A, () =>
      connector.query(`UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, [ORG_B]),
    );
    check(`A cannot update B in ${table}`, updated.rowCount === 0);

    const deleted = await asTenant(ORG_A, () =>
      connector.query(`DELETE FROM ${table} WHERE org_id = $1`, [ORG_B]),
    );
    check(`A cannot delete B in ${table}`, deleted.rowCount === 0);
  }

  let insertBlocked = false;
  try {
    await asTenant(ORG_A, () =>
      connector.query(
        `INSERT INTO public.customers (org_id, customer_id, name, email, city)
         VALUES ($1, $2, $3, $4, $5)`,
        [ORG_B, "cus-cross", "Cross Tenant", "cross@example.test", "Karachi"],
      ),
    );
  } catch (error) {
    insertBlocked = error?.code === "42501";
  }
  check("A cannot insert a row for B", insertBlocked);

  // 6. Nothing leaked into B.
  for (const table of TABLES) {
    check(`B rows still intact in ${table}`, (await count(table, ORG_B)) > 0);
  }

  // 7. Step 07 company settings follow the same policy.
  const settingsTable = await owner.query(
    `SELECT 1 FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name = 'company_settings'`,
  );
  check("company_settings table exists", settingsTable.rowCount === 1);

  if (settingsTable.rowCount === 1) {
    for (const tenant of [ORG_A, ORG_B]) {
      await asOwner(tenant, () =>
        owner.query(
          `INSERT INTO public.company_settings (organization_id, currency, fiscal_year_start, sales_threshold)
           VALUES ($1, $2, 2, 0)
           ON CONFLICT (organization_id) DO UPDATE SET currency = EXCLUDED.currency`,
          [tenant, tenant === ORG_A ? "USD" : "EUR"],
        ),
      );
    }

    const ownSettings = await asTenant(ORG_A, () =>
      connector.query("SELECT currency FROM public.company_settings"),
    );
    check(
      "A reads only its own settings",
      ownSettings.rows.length === 1 && ownSettings.rows[0].currency === "USD",
    );

    const crossSettings = await asTenant(ORG_A, () =>
      connector.query(
        "SELECT currency FROM public.company_settings WHERE organization_id = $1",
        [ORG_B],
      ),
    );
    check("A cannot read B settings", crossSettings.rows.length === 0);

    const crossUpdate = await asTenant(ORG_A, () =>
      connector.query(
        "UPDATE public.company_settings SET currency = 'XXX' WHERE organization_id = $1",
        [ORG_B],
      ),
    );
    check("A cannot update B settings", crossUpdate.rowCount === 0);
  }
} finally {
  try {
    if (ownerConnected) await cleanup();
  } catch (error) {
    console.error("Cleanup failed; remove the rls-test-a/b rows by hand.", error.message);
  }
  await connector.end().catch(() => {});
  await owner.end().catch(() => {});
}

console.log(`\n${checks - failures.length}/${checks} checks passed.`);
if (failures.length > 0) {
  console.error(`Failed: ${failures.join("; ")}`);
  process.exit(1);
}
console.log(`RLS matrix (${branch} branch): all checks passed.`);
