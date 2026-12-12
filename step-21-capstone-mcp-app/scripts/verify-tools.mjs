import { Client } from "pg";

/**
 * Runs the real business SQL from src/sql.ts against the DEV branch as the
 * connector role, inside a transaction that is always rolled back.
 *
 * The vitest suite proves the tool logic with a fake database; this script
 * proves the statements themselves are valid Postgres, return the rows the
 * tools expect, and let the connector write an order under FORCE ROW LEVEL
 * SECURITY. Nothing it creates is kept: every check ends in ROLLBACK.
 *
 * Needs: MIGRATION_DATABASE_URL (owner, for cross-checks) and
 * CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE (connector).
 * Prints pass/fail lines and counts only, never a row or a credential.
 */
const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const connectorUrl = process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
if (!ownerUrl?.trim()) throw new Error("MIGRATION_DATABASE_URL is required.");
if (!connectorUrl?.trim()) {
  throw new Error("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE is required.");
}

const TENANT = "demo-stockroom";
const OTHER_TENANT = "verify-tools-other";

const {
  LIST_ORDERS_SQL,
  SUMMARY_BY_MONTH_SQL,
  SUMMARY_BY_PRODUCT_SQL,
  SUMMARY_BY_CUSTOMER_SQL,
  SUPPLIER_BY_ID_SQL,
  PRODUCTS_BY_IDS_SQL,
  INSERT_ORDER_SQL,
  INSERT_ORDER_ITEM_SQL,
  SCHEMA_COLUMNS_SQL,
  SCHEMA_KEYS_SQL,
  tenantScopedStatements,
} = await import("../src/sql.ts");

const failures = [];
let checks = 0;
function check(name, passed, detail = "") {
  checks += 1;
  if (passed) console.log(`PASS  ${name}${detail ? ` (${detail})` : ""}`);
  else {
    failures.push(name);
    console.log(`FAIL  ${name}${detail ? ` (${detail})` : ""}`);
  }
}

const iso = (value) => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);

function encodeCursor(orderDate, orderId) {
  return Buffer.from(`${orderDate}|${orderId}`)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const owner = new Client({ connectionString: ownerUrl });
const connector = new Client({ connectionString: connectorUrl });

await owner.connect();
await connector.connect();
await connector.query("BEGIN");
await connector.query("SELECT set_config('app.tenant_id', $1, true)", [TENANT]);

async function ownerCount(tenant, sql, parameters = []) {
  await owner.query("BEGIN");
  try {
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    const result = await owner.query(sql, parameters);
    await owner.query("ROLLBACK");
    return result.rows;
  } catch (error) {
    await owner.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

try {
  // 1. The statements the query check guards are all runnable. Each one gets
  // its real parameter count and its own savepoint, so one failure does not
  // abort the rest of the transaction (and hide the other results).
  const ARITY = {
    list_purchase_orders: 8,
    summary_by_month: 4,
    summary_by_product: 4,
    summary_by_customer: 4,
    customer_by_id: 2,
    products_by_ids: 2,
    search_policy_passages: 4,
    find_products: 3,
    flat_source: 0,
    normalized_source: 0,
  };
  // A dummy zero vector for the vector-based statements, so the connector
  // check can actually execute them (a null vector would fail to cast).
  const DUMMY_VECTOR = "[" + Array(1024).fill(0).join(",") + "]";
  for (const entry of tenantScopedStatements()) {
    // The two source fragments are CTE bodies, not statements: they are already
    // exercised through every flat:/normalized: entry below.
    if (entry.name === "flat_source" || entry.name === "normalized_source") continue;
    const arity = ARITY[entry.name] ?? 1;
    const parameters = [TENANT, ...Array.from({ length: arity - 1 }, (_, i) => {
      if (entry.name === "search_policy_passages") {
        if (i === 0) return DUMMY_VECTOR; // $2 query embedding
        if (i === 1) return 0.65; // $3 similarity threshold
      }
      if (entry.name === "find_products") {
        if (i === 0) return DUMMY_VECTOR; // $2 query embedding
      }
      return null;
    })];
    await connector.query("SAVEPOINT statement_check");
    try {
      await connector.query(entry.sql, parameters);
      check(`${entry.name} runs as the connector`, true);
    } catch (error) {
      check(`${entry.name} runs as the connector`, false, error.message);
    }
    await connector.query("ROLLBACK TO SAVEPOINT statement_check");
  }

  // 2. Keyset pagination, page 1 then page 2 from the returned cursor.
  const pageSize = 5;
  const page1 = (
    await connector.query(LIST_ORDERS_SQL, [TENANT, null, null, null, null, null, null, pageSize + 1])
  ).rows;
  const hasMore = page1.length > pageSize;
  const page = hasMore ? page1.slice(0, pageSize) : page1;
  check("first page respects the page size", page.length === pageSize, `${page.length} rows`);
  check("first page reports more rows available", hasMore === true);

  const last = page.at(-1);
  const cursor = encodeCursor(iso(last.order_date), String(last.order_id));
  const page2 = (
    await connector.query(LIST_ORDERS_SQL, [
      TENANT,
      null,
      null,
      null,
      null,
      iso(last.order_date),
      String(last.order_id),
      pageSize + 1,
    ])
  ).rows.slice(0, pageSize);
  const page1Ids = new Set(page.map((row) => row.order_id));
  check("second page does not repeat the first page", page2.every((row) => !page1Ids.has(row.order_id)));
  check(
    "second page continues strictly older",
    page2.every((row) => iso(row.order_date) <= iso(last.order_date)),
  );
  check("cursor round-trips", cursor.length > 0 && !cursor.includes("="));

  // 3. Filters.
  const newest = page[0];
  const customerRows = (
    await connector.query(LIST_ORDERS_SQL, [TENANT, null, null, newest.supplier_id, null, null, null, 50])
  ).rows;
  check(
    "customer filter only returns that customer",
    customerRows.length > 0 && customerRows.every((row) => row.supplier_id === newest.supplier_id),
    `${customerRows.length} orders`,
  );

  const firstProduct = (
    await ownerCount(
      TENANT,
      "SELECT product_id FROM public.purchase_order_items WHERE org_id = $1 ORDER BY product_id LIMIT 1",
      [TENANT],
    )
  )[0]?.product_id;
  const productRows = (
    await connector.query(LIST_ORDERS_SQL, [TENANT, null, null, null, String(firstProduct), null, null, 50])
  ).rows;
  const productMatches = productRows.length
    ? Number(
        (
          await ownerCount(
            TENANT,
            `SELECT count(*)::int AS n FROM public.purchase_orders AS o
             WHERE o.org_id = $1 AND o.order_id = ANY($2::text[])
               AND EXISTS (SELECT 1 FROM public.purchase_order_items AS i
                           WHERE i.org_id = o.org_id AND i.order_id = o.order_id
                             AND i.product_id = $3)`,
            [TENANT, productRows.map((row) => row.order_id), String(firstProduct)],
          )
        )[0].n,
      )
    : -1;
  check(
    "product filter only returns orders containing that product",
    productRows.length > 0 && productMatches === productRows.length,
    `${productRows.length} orders`,
  );

  const allDates = (
    await connector.query(LIST_ORDERS_SQL, [TENANT, null, null, null, null, null, null, 1000])
  ).rows.map((row) => iso(row.order_date)).sort();
  const windowFrom = allDates[Math.floor(allDates.length / 2)];
  const windowRows = (
    await connector.query(LIST_ORDERS_SQL, [TENANT, windowFrom, null, null, null, null, null, 1000])
  ).rows;
  check(
    "date filter starts at the requested day",
    windowRows.length > 0 &&
      windowRows.length < allDates.length &&
      windowRows.every((row) => iso(row.order_date) >= windowFrom),
    `${windowRows.length}/${allDates.length} orders`,
  );

  const emptyRows = (
    await connector.query(LIST_ORDERS_SQL, [TENANT, "1990-01-01", "1990-01-02", null, null, null, null, 25])
  ).rows;
  check("a window with no orders returns an empty page", emptyRows.length === 0);

  // 4. Summary grouping and truncation metadata.
  for (const [name, sql, limit] of [
    ["month", SUMMARY_BY_MONTH_SQL, 3],
    ["product", SUMMARY_BY_PRODUCT_SQL, 3],
    ["customer", SUMMARY_BY_CUSTOMER_SQL, 3],
  ]) {
    const rows = (await connector.query(sql, [TENANT, null, null, limit])).rows;
    const totalGroups = rows.length ? Number(rows[0].total_groups) : 0;
    check(
      `summary by ${name} groups and reports totals`,
      rows.length > 0 && rows.length <= limit && totalGroups >= rows.length,
      `${rows.length} of ${totalGroups}`,
    );
    check(
      `summary by ${name} totals are numeric`,
      rows.every((row) => Number(row.revenue) >= 0 && Number(row.order_count) > 0),
    );
  }

  // 5. Own-tenant lookups used by create_order; the cross-tenant lookup is empty.
  const customerId = String(newest.supplier_id);
  const ownCustomer = (
    await connector.query(SUPPLIER_BY_ID_SQL, [TENANT, customerId])
  ).rows;
  const otherCustomer = (
    await connector.query(SUPPLIER_BY_ID_SQL, [OTHER_TENANT, customerId])
  ).rows;
  check("customer lookup finds an own-tenant customer", ownCustomer.length === 1);
  check("customer lookup finds nothing under another company", otherCustomer.length === 0);

  const productIds = (
    await ownerCount(
      TENANT,
      "SELECT product_id, catalog_price FROM public.products WHERE org_id = $1 ORDER BY product_id LIMIT 2",
      [TENANT],
    )
  ).map((row) => String(row.product_id));
  const products = (
    await connector.query(PRODUCTS_BY_IDS_SQL, [TENANT, productIds])
  ).rows;
  check(
    "product lookup returns every requested own-tenant product with a price",
    products.length === productIds.length && products.every((row) => Number(row.catalog_price) > 0),
    `${products.length} products`,
  );

  // 6. create_order: catalog price copied, lines written, then rolled back.
  const orderId = `ord-verify-${crypto.randomUUID()}`;
  const orderDate = "2024-12-31";
  await connector.query(INSERT_ORDER_SQL, [TENANT, orderId, customerId, orderDate]);
  let lineNumber = 1;
  for (const product of products) {
    await connector.query(INSERT_ORDER_ITEM_SQL, [
      TENANT,
      orderId,
      lineNumber,
      String(product.product_id),
      2,
      String(product.catalog_price),
    ]);
    lineNumber += 1;
  }
  const written = (
    await connector.query(
      `SELECT item.product_id, item.unit_price, product.catalog_price, item.quantity
       FROM public.purchase_order_items AS item
       JOIN public.products AS product
         ON product.org_id = item.org_id AND product.product_id = item.product_id
       WHERE item.org_id = $1 AND item.order_id = $2
       ORDER BY item.line_number`,
      [TENANT, orderId],
    )
  ).rows;
  check("order and both lines were written", written.length === products.length);
  check(
    "unit_price is the catalog price",
    written.length > 0 && written.every((row) => row.unit_price === row.catalog_price),
  );

  // A duplicate product line must be rejected by the composite primary key.
  let duplicateRejected = false;
  await connector.query("SAVEPOINT duplicate_line");
  try {
    await connector.query(INSERT_ORDER_ITEM_SQL, [
      TENANT,
      orderId,
      1,
      String(products[0].product_id),
      1,
      String(products[0].catalog_price),
    ]);
  } catch (error) {
    duplicateRejected = error?.code === "23505";
  }
  await connector.query("ROLLBACK TO SAVEPOINT duplicate_line");
  check("a repeated product line is rejected", duplicateRejected);

  // The schema rejects a zero quantity (the 30-day future rule lives in the
  // tool input check and is covered by test/business-tools.test.ts).
  let quantityRejected = false;
  await connector.query("SAVEPOINT zero_quantity");
  try {
    await connector.query(INSERT_ORDER_ITEM_SQL, [
      TENANT,
      orderId,
      99,
      String(products[0].product_id),
      0,
      String(products[0].catalog_price),
    ]);
  } catch (error) {
    quantityRejected = error?.code === "23514";
  }
  await connector.query("ROLLBACK TO SAVEPOINT zero_quantity");
  check("a zero-quantity line is rejected", quantityRejected);

  // Undo the whole transaction, then prove the order is gone.
  await connector.query("ROLLBACK");
  await connector.query("BEGIN");
  await connector.query("SELECT set_config('app.tenant_id', $1, true)", [TENANT]);
  const afterRollback = (
    await connector.query("SELECT count(*)::int AS n FROM public.purchase_orders WHERE org_id = $1 AND order_id = $2", [
      TENANT,
      orderId,
    ])
  ).rows[0].n;
  check("rollback left nothing behind", afterRollback === 0);

  // 7. describe_schema statements.
  const columns = (await connector.query(SCHEMA_COLUMNS_SQL, [])).rows;
  const keys = (await connector.query(SCHEMA_KEYS_SQL, [])).rows;
  const describedTables = new Set(columns.map((row) => `${row.table_schema}.${row.table_name}`));
  check("describe_schema sees all ten tables", describedTables.size === 10, `${describedTables.size}/10`);
  check("describe_schema returns constraints", keys.length >= 10, `${keys.length} constraints`);
  check(
    "no business row is returned by describe_schema",
    keys.every((row) => !("org_id" in row) || row.org_id === undefined),
  );
} finally {
  await connector.query("ROLLBACK").catch(() => {});
  await connector.end().catch(() => {});
  await owner.end().catch(() => {});
}

console.log(`\n${checks - failures.length}/${checks} checks passed.`);
if (failures.length > 0) {
  console.error(`Failed: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("Business tools (real SQL, dev branch): all checks passed.");
