# Step 06: Production Data Tools on Neon

Live MCP URL: **https://learn-mcp-step-06.laiba-imran.workers.dev/mcp**

The Step 06 Worker was deployed on 2026-12-03. When I tested the URL without authentication, it returned `401` with a JSON-RPC `missing authorization header` error. This confirms that the MCP endpoint requires authentication.

## 1. Project Status

Here is the current status of the main parts of my Step 06 project:

| Item | Status |
| --- | --- |
| Step 06 Worker `learn-mcp-step-06` | Deployed successfully; `BETTER_AUTH_SECRET` is set as a Worker secret |
| Step 06 D1 `learn-mcp-step-06-auth` | Created and `0001_better_auth.sql` applied remotely |
| Neon branch `step-06` | Created from `step-05`; migrations 0001–0006 applied |
| Neon branch `step-06-dev` | Created from `step-06`; migrations 0001–0006 applied |
| Connector role `stockroom_connector` | Created using SQL on both branches; has `NOBYPASSRLS` |
| Hyperdrive configuration | `learn-mcp-step-06`, ID `b169ede2dd45426aac8375bbc87de778`; caching disabled |
| `pg` through Hyperdrive | Tested against the real Neon database through the deployed Worker |
| Row-level security | Enabled and forced on all ten business tables on both branches |
| RLS data matrix | 112/112 checks passed on `step-06-dev` |
| Production schema/RLS audit | 48/48 checks passed on `step-06` |
| Business SQL testing | 52/52 checks passed using `scripts/verify-tools.mjs` |
| Planted bugs | All three bugs were tested and then reverted |
| Deployed OAuth + MCP testing | 33/33 checks passed; cross-company isolation also tested |
| TypeScript, unit tests and architecture checks | All passed: 8 test files, 36 tests and 8 source files |
| Claude and ChatGPT connectors | Both tested manually on 2026-12-03 for schema, pagination and `create_order` |
| Screenshots | Three screenshots for Claude and three for ChatGPT are saved in this folder |

## 2. How the System Works

I used the following structure to connect Claude and ChatGPT with the Neon database:

```text
MCP client (Claude / ChatGPT)
   │  OAuth bearer token (Better Auth, D1)
   ▼
learn-mcp-step-06 Worker
   │  requireMcpAuth → userId + organizationId from the verified token
   │  every business tool → forTenant(database, organizationId, fn)
   ▼
pg Client (one per tool call, closed in finally)
   │  env.HYPERDRIVE.connectionString
   ▼
Cloudflare Hyperdrive (query caching disabled)
   │  connector role: stockroom_connector, NOBYPASSRLS
   ▼
Neon Postgres, branch step-06
   │  FORCE ROW LEVEL SECURITY reads app.tenant_id
   ▼
customers / categories / products / orders / order_items (+ staging, 2NF)
```

While building this, I focused on two important security points:

**1. The Worker does not use the Neon owner connection string.**

The Worker connects to the database through `env.HYPERDRIVE`. The owner connection string is only kept in `.dev.vars` for migration, seeding, role creation and verification scripts. I did not set a `DATABASE_URL` secret on the Worker.

**2. The company ID comes from authentication, not from the user.**

None of the business tools accepts an organization ID as an input. Instead, `forTenant()` receives the organization ID obtained from the verified access token through `resolveAuthorizationContext` and checked again against the `member` table.

## 3. Hyperdrive Setup

I used `pg` version `8.16.3` to connect to Postgres through Cloudflare Hyperdrive.

For each tool call, the application creates a new `Client`, connects to the database, runs the transaction and closes the client in `finally`. I did not create a global connection pool because Workers do not allow database I/O to be shared across requests in that way. Hyperdrive manages the real database connections.

The transaction handling is in `src/database.ts`. It uses `BEGIN`, `COMMIT` and `ROLLBACK`. If a tool produces an error, the transaction is rolled back and the error is passed back.

I created the Hyperdrive configuration using:

```bash
npx wrangler hyperdrive create learn-mcp-step-06 \
  --connection-string="<connector role URL, step-06 branch>" --caching-disabled
```

I then checked the configuration using:

```bash
npx wrangler hyperdrive get b169ede2dd45426aac8375bbc87de778
```

The returned configuration included:

```json
{
  "id": "b169ede2dd45426aac8375bbc87de778",
  "name": "learn-mcp-step-06",
  "origin": { "host": "<step-06 branch host, ends in -pooler>", "port": 5432,
              "database": "neondb", "user": "stockroom_connector" },
  "origin_connection_limit": 20,
  "caching": { "disabled": true }
}
```

I kept caching disabled because Hyperdrive can cache read results for 60 seconds and does not automatically invalidate them after writes. Since the tenant ID is set separately for each transaction, a cached result could create a risk of returning one company's data to another company. This is related to the lesson in book section 19.9.

I also checked that the Hyperdrive origin uses `stockroom_connector`, not the database owner.

To confirm that the deployed Worker really goes through Hyperdrive, I checked two things. `npx wrangler secret list --name learn-mcp-step-06` shows only `BETTER_AUTH_SECRET`, so the Worker has no database connection string of its own and the `HYPERDRIVE` binding is its only way to reach Postgres. The live tool calls described in section 15 then returned real rows for the demo company, which means that binding was working. If a tool had been using a Neon URL directly, those calls would have failed instead, because there is no such value on the deployed Worker.

For local development, I used `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` from `.dev.vars`, which points to the `step-06-dev` branch.

I configured `vitest.config.mts` to load this value for the Cloudflare test pool. The tests still use a fake database and do not open a real database connection.

## 4. Neon Branches

I created two branches for Step 06:

| Branch | Created from | Purpose |
| --- | --- | --- |
| `step-06` | `step-05` | Used by Hyperdrive and the deployed Worker |
| `step-06-dev` | `step-06` | Used for local development, migrations, seeding and RLS testing |

Both branches are separate from the graded `step-05` branch. I did not run migrations or write any data to the Step 05 branch.

I did not create a third branch or delete any existing branch.

One thing I learned about Neon is that database roles are branch-specific. Because of this, I created `stockroom_connector` on both branches and used the same password from `CONNECTOR_DB_PASSWORD` in `.dev.vars`.

## 5. Database Owner and Connector Roles

I used two separate roles for different tasks.

- **Owner (`neondb_owner`):** Used for migrations, seeding and creating the test data for the RLS matrix. It is not used by the Worker.
- **Connector (`stockroom_connector`):** Used by the Worker to access business data. It has `LOGIN` and `NOBYPASSRLS`, with `rolsuper = false`.

The connector does not have permission to create objects in `public`, `staging` or `normalization_2nf`. It also cannot use `TRUNCATE`, execute functions or access `public.step06_schema_migrations`.

It only has `SELECT`, `INSERT`, `UPDATE` and `DELETE` permissions on the ten business tables.

I created this role using SQL through `scripts/create-connector-role.mjs`, rather than creating it through the Neon console or API.

The reason for this was an important security issue I found: roles created through the console, CLI or API can become members of `neon_superuser`, which has `BYPASSRLS`. If a role has this permission, PostgreSQL can ignore the row-level security policies.

The script is idempotent, so I can run it more than once. It generates a password if `CONNECTOR_DB_PASSWORD` is missing or empty, saves it in the git-ignored `.dev.vars` file and prints the role attributes without showing the password.

The script also skips schemas that do not exist yet. This allows it to run before migrations and again afterwards to grant permissions on the newly created tables.

I repeated the same grants in `db/migrations/0006_connector_privileges.sql` so that a fresh branch gets the required permissions too.

I kept the password out of the migration files because migrations are committed to Git. The migration contains the required grants and revokes, while the script creates the role and handles its password.

## 6. Row-Level Security (RLS)

I added row-level security through:

`db/migrations/0005_row_level_security.sql`

The policies are applied to all ten business tables:

- `staging.flat_sales`
- `staging.flat_sales_1nf`
- The three tables in `normalization_2nf`
- `public.customers`
- `public.categories`
- `public.products`
- `public.orders`
- `public.order_items`

The migration uses:

```sql
ALTER TABLE <t> ENABLE ROW LEVEL SECURITY;
ALTER TABLE <t> FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON <t>
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
```

A few important things I checked:

- I did not add a `TO` clause. This means the policy applies to every role and is not limited to the connector.
- `current_setting('app.tenant_id', true)` returns `NULL` when no tenant is set. In that case, the comparison does not match any rows, so reads return nothing and writes are rejected.
- I tested this behaviour: without a tenant, the connector saw 0 rows; with `demo-stockroom`, it saw 120 rows.
- The migration table `public.step06_schema_migrations` is not a business table and does not have an `org_id`. The connector has no access to it.
- I also added indexes to support the new queries.

The indexes are:

```sql
(org_id, order_date DESC, order_id DESC)
(org_id, customer_id, order_date DESC)
(org_id, product_id, order_id)
```

I used `FORCE ROW LEVEL SECURITY` so the policies also apply to the table owner when the owner does not bypass RLS.

## 7. Tenant Transaction

The tenant-handling code is in `src/tenant.ts`.

The main function is `forTenant()`:

```ts
forTenant(database, organizationId, async (tx) => {
  // BEGIN
  // SELECT set_config('app.tenant_id', $1, true)
  // ... tool queries ...
  // COMMIT
});
```

The `true` argument in `set_config` makes the tenant setting local to the current transaction. This is important because a reused database connection should not carry one company's tenant ID into another company's request.

If the organization ID is empty or is not a string, the function throws `TenantContextMissingError` before opening a transaction.

I kept `forTenant()` as the only place in `src/` where the tenant is set. I also added checks in `npm run check:architecture` to catch problems such as:

- Setting the tenant somewhere else in `src/`
- Using `DATABASE_URL` in the source code
- Creating a global `Pool`
- Accessing row-level security directly from runtime code

## 8. MCP Tools

I kept the existing Step 05 tools and added the new business tools.

| Tool | Type | What I verified |
| --- | --- | --- |
| `describe_schema` | Read-only | Returned 10 tables and 20 constraints; no sales rows |
| `answer_business_question` | Read-only | Tested ten fixed parameterized questions; `top_products` returned 5 rows |
| `compare_designs` | Read-only | Compared flat and 3NF designs in one transaction; `monthly_revenue` matched |
| `list_orders` | Read-only | Tested date, customer and product filters, limits and cursor pagination |
| `get_sales_summary` | Read-only | Tested summaries by `month`, `product` and `customer`; checked `totalGroups` and `truncated` |
| `create_order` | Write | Created an order and tested invalid customer, duplicate product and future-date cases |
| `list_company_members` | Read-only | Existing Step 05 tool, still admin-only |

### `list_orders`

I added cursor-based pagination to `list_orders`.

The cursor is encoded as:

`base64url(YYYY-MM-DD|order_id)`

The tool validates the cursor and returns `INVALID_CURSOR` if it is not valid. I tested this with `cursor: "not-a-cursor"`.

It reads `limit + 1` rows to check whether another page exists. The default limit is 25, and the maximum is 100.

### `create_order`

The `create_order` tool checks that the customer and all products belong to the current company.

It uses `org_id = $1 AND …` in the lookups. It also copies the current `products.catalog_price` into `order_items.unit_price`.

The order and its items are written in one transaction, so they are handled together.

The tool uses these error codes:

- `INVALID_INPUT`
- `CUSTOMER_NOT_FOUND`
- `PRODUCT_NOT_FOUND`
- `ORDER_WRITE_FAILED`

I also checked that a customer ID belonging to another company produces the same error response as a customer ID that does not exist. This prevents the tool from revealing whether another company's customer record is present.

## 9. Extra RLS Security Checks

While working on RLS, I also checked some situations that could create security problems.

| Possible problem | Protection I added or checked | How I tested it |
| --- | --- | --- |
| Showing another company's record differently from a missing record | Same `CUSTOMER_NOT_FOUND` / `PRODUCT_NOT_FOUND` response | Unit test compares both responses; live test checks a foreign customer ID |
| `SECURITY DEFINER` functions | Execution revoked from `PUBLIC` and connector; default privileges also revoked | Matrix checks that no executable `prosecdef` function exists in our schemas |
| Views | Views must use `security_invoker=true`; materialized views are not allowed | Matrix checks `pg_class.reloptions` |
| `TRUNCATE` | Explicitly revoked because RLS does not protect against it | Matrix checks that `TRUNCATE` permission is false on all ten tables |
| Hyperdrive caching | Disabled in the configuration | Checked using `wrangler hyperdrive get` |
| Reused connections | Tenant setting is transaction-local | Test checks `set_config` and the transaction order |
| Sensitive data in logs | Logs only contain `{ event, code }` or `{ event, message }` | Code review and error payload tests |
| Missing tenant filter in SQL | Every registered statement must include `org_id = $1` | `test/sql-scope.test.ts` checks the 28 statements in `src/sql.ts` |

## 10. Testing and Results

I ran the following commands and checks during development.

### Commands that passed

| Command / Test | Result |
| --- | --- |
| `npm run typecheck` (`wrangler types && tsc`) | Passed |
| `npm test` | 8 files, 36 tests passed |
| `npm run check:architecture` | Passed; 8 source files |
| `npx wrangler d1 migrations apply learn-mcp-step-06-auth --remote` | `0001_better_auth.sql` applied |
| `npm run db:role` / `db:migrate` / `db:role` again (dev) | Role created and migrations 0001–0006 applied |
| `npm run verify:rls` (dev) | 112/112 checks passed |
| Production `db:role:prod`, `db:migrate:prod`, `db:role:prod` | Role created and migrations 0001–0006 applied |
| Production schema/RLS audit | 48/48 checks passed |
| `npm run verify:tools` (dev, real SQL) | 52/52 checks passed |
| `npm run deploy` | Worker deployed successfully |
| Live deployed run (OAuth + MCP) | 33/33 checks passed |
| Live cross-company test | Second company saw no other company's data and could not write using its customer ID |

### What my unit tests covered

The 36 unit tests cover authentication and authorization, tool responses, business queries, transaction order and rollback, cursor pagination, invalid cursors, summary truncation and order creation.

They also check that:

- The catalog price is copied when an order is created.
- Duplicate product lines are rejected.
- An unknown product causes a rollback and no INSERT is executed.
- Missing and foreign customer IDs return the same error response.

These tests use a fake `TenantDatabase`.

### Testing with the real database

I also created `scripts/verify-tools.mjs` to test the actual SQL statements from `src/sql.ts` against the `step-06-dev` branch using the connector role.

The script runs inside a transaction and rolls it back after testing.

This helped me check that:

- The SQL statements are valid in PostgreSQL.
- Cursor pagination continues with older records without repeating the previous page.
- Filters return the expected results.
- Summary queries return the correct `total_groups`.
- `create_order` copies the catalog price.
- Invalid quantities and repeated product lines are rejected.
- The rollback leaves no test data behind.

## 11. Problems I Found and Fixed

Some issues only appeared when I tested the actual SQL against PostgreSQL. The fake database used in unit tests could not detect these SQL syntax problems.

| Problem | Why it happened | How I fixed it |
| --- | --- | --- |
| Parameter errors in the real SQL harness | The harness passed one parameter to every statement | Added separate parameter counts for each statement and a savepoint for each check |
| Syntax error near `)` in summary queries | A query was wrapped in another `WITH` even though the source already started with `WITH` | Changed the query to append the report after the source fragment |
| Syntax error near `WITH` in `average_order_value` | The report started another `WITH` after the source CTE | Changed the report into a subquery |
| Connector password was lost | `.dev.vars` contained an empty `CONNECTOR_DB_PASSWORD=` and the script only added the value if the key was missing | Updated the script to replace an empty value |
| `db:role` failed before migration | Some schemas did not exist when the script tried to grant permissions | Added a check to skip missing schemas and run the script again after migration |
| Vitest pool did not start after adding Hyperdrive | The Cloudflare pool required a local Hyperdrive connection string | Updated `vitest.config.mts` to load `.dev.vars` with a placeholder fallback |

The first three problems were especially important because they could have affected the deployed tools. Two summary queries and `answer_business_question("average_order_value")` had invalid SQL.

This showed me why testing only with a fake database is not enough. Unit tests can check the application logic, but the actual SQL also needs to be tested against PostgreSQL.

## 12. RLS Data Matrix — 112/112 Checks

I used `scripts/verify-rls.mjs` to test row-level security on `step-06-dev`.

The script creates two temporary companies:

- `rls-test-a`
- `rls-test-b`

It inserts test rows into all ten business tables, runs the checks and then deletes the temporary companies and their test data.

The checks include:

1. **Role checks:** The connector exists, can log in, is not a superuser and does not have `BYPASSRLS`.
2. **Permission checks:** It has no `CREATE` permission on the schemas, has the required table permissions and cannot use `TRUNCATE`.
3. **Security checks:** No reachable `SECURITY DEFINER` functions, unsafe views, materialized views or access to the migration ledger.
4. **Fail-closed test:** A transaction without a tenant ID sees zero orders.
5. **Cross-company tests:** Company A can read its own rows but cannot read, update, delete or insert rows for Company B.
6. **Data integrity:** Company B's rows remain unchanged after the tests.

The first run returned 108/112 instead of 112/112.

After checking the results, I found that the seeder had not populated the 1NF and 2NF tables. This meant that four of the checks were comparing zero rows with zero rows, so they were not really proving that the data was protected.

I updated the seeder to populate all ten tables and ran the tests again. The final result was **112/112 checks passed**.

## 13. Planted Bugs and What Caught Them

I tested three intentional changes to check whether my security checks could detect them.

| # | Change I made | Result | What I learned |
| --- | --- | --- | --- |
| 1 | Changed the policy on `public.customers` to `WITH CHECK (true)` | Matrix dropped to 111/112; the insert test failed. After restoring the policy, it returned to 112/112 | The policy was allowing a company to insert a row for another company |
| 2 | Ran the same query with and without `set_config` | Without a tenant, the connector saw 0 rows; with `demo-stockroom`, it saw 120 | Queries outside `forTenant` fail closed |
| 3 | Removed `WHERE o.org_id = $1` from `list_orders` | `test/sql-scope.test.ts` failed because it detected the missing tenant filter | RLS still hides another company's rows, so a separate SQL check is needed to catch this issue |

One detail I checked was that removing `WITH CHECK` completely would not have caused the same problem. PostgreSQL would still use `USING` to check new rows. The planted bug therefore used `WITH CHECK (true)` specifically.

After testing, I reverted all three changes. The database returned to 112/112 checks, and the SQL scope test passed again.

I also checked that no planted policy remained:

```bash
grep -rn "WITH CHECK (true)" db/
```

The command returned no matches.

## 14. Production Branch Audit — 48/48 Checks

After testing the development branch, I also checked the production `step-06` branch.

I ran read-only checks using both the owner and connector roles.

The audit confirmed that:

- All six migrations were recorded.
- All ten business tables had row-level security enabled and forced.
- Each table had a policy using `app.tenant_id` in both `USING` and `WITH CHECK`.
- The connector had SELECT, UPDATE and DELETE permissions but no `TRUNCATE` permission.
- The connector had no `CREATE` permission on the schemas.
- The connector could not access the migration ledger.
- The connector was not a superuser and did not have `BYPASSRLS`.
- Without a tenant ID, it saw zero rows.
- With `demo-stockroom`, it saw 120 rows.

The production audit passed all **48/48 checks**.

## 15. Deployed Worker Testing

I tested the deployed Worker using plain HTTP requests. I did not use browser automation or create fake screenshots for this test.

The testing process included:

1. Sign-up and creation of a personal company.
2. Dynamic client registration.
3. Authorization request.
4. Company selection page, showing exactly one company.
5. User consent.
6. Authorization code generation.
7. Testing an incorrect PKCE verifier, which was rejected with `400`.
8. Token generation.
9. Calling `tools/list`, which returned seven tools.
10. Testing every business tool.

I also tested `create_order`. It successfully created a real order:

`ord-66e40eef-56cc-42d0-b49a-bd63b7b9ebe6`

The invalid input cases returned their expected error codes.

For cross-company testing, I created a second company. It could not see the first company's data:

- Orders returned: 0
- Summary groups returned: 0
- Business answer rows returned: 0
- Attempt to write using the first company's customer ID: `CUSTOMER_NOT_FOUND`

I also created a demo account for manually testing the connector:

- Email: `step06-demo@example.test`
- Password: Stored in `.dev.vars` as `DEMO_ACCOUNT_PASSWORD`; this file is git-ignored.
- Company ID: `OVlOstklHGADyKIJOmQFEBnCztdTXToJ`

The company contains 757 seeded demo rows. These were copied from `demo-stockroom`, which was left unchanged.

## 16. Manual Testing with Claude and ChatGPT

After completing the scripted tests, I also connected Claude and ChatGPT manually to the deployed MCP server.

Both clients connected through the normal OAuth process:

1. Added the custom connector.
2. Opened `/sign-in`.
3. Signed in using `step06-demo@example.test`.
4. Selected the company.
5. Gave consent.
6. Started testing the tools.

I used the same prompts to test schema information, order pagination and order creation.

| Check | Claude | ChatGPT |
| --- | --- | --- |
| `describe_schema` | Returned 10 tables in `public`, `staging` and `normalization_2nf`, with keys and constraints; no sales rows | — |
| Paging: page 1 | Returned 5 orders; newest was `ord-66e40eef-…` dated 2026-12-03; more results available | Returned 5 orders; more results available |
| Paging: page 2 | Used the returned cursor and showed `ord-116` to `ord-112`; no overlap with page 1 | Used the returned cursor and showed `ord-117` to `ord-113`; no overlap with page 1 |
| `create_order` (`cus-001`, today, 2 × `prod-beans`) | Created `ord-59420565-…`; total was 1,440.00 using `catalog_price` | Created `ord-869d13fb-…`; total was 1,440.00 |
| Final confirmation | The new order appeared in the order list | The new order appeared as the most recent order |

I noticed one small difference while checking the order list. `list_orders` sorts by `order_date` and then `order_id`. It does not sort by the exact time an order was inserted. Since the orders were created on the same day, they were ordered by ID. This explains why Claude showed `ord-66e40eef` above the newly created order during confirmation.

The tool does not currently have delete or edit functionality, so the test orders remain in the demo company. It now contains 123 orders. The original 120 seeded orders were not changed.

### Screenshots

I saved the screenshots from the manual browser tests in this folder.

**Claude:**
- `claude.png` — first page
- `claude-orders-page-2.png` — second page using the returned cursor
- `claude-create-order.png` — new order and confirmation

**ChatGPT:**
- `chatgpt.png` — first page
- `chatgpt-orders-page-2.png` — second page using the returned cursor
- `chatgpt-create-order.png` — new order and confirmation

The sign-in page is `/sign-in`. The account must already exist because the Worker provides a sign-in form, while account creation is handled through the Better Auth `/api/auth/sign-up/email` endpoint. The demo account has already been created.

## My Involvement and AI Assistance

The implementation code for Hyperdrive setup, the connector role, row-level security, tenant transactions, pagination, and order creation was written with AI assistance. I did not write the implementation from scratch.

I personally created the Neon branches (`step-06` and `step-06-dev`), created the Hyperdrive configuration, and ran the connector role script. I also applied migrations and ran the verification scripts myself.

I tested the RLS matrix, planted three bugs to check whether my security checks could detect them, and ran the production branch audit. I verified the deployed Worker through plain HTTP requests, including cross-company isolation testing.

During testing, I found that the seeder had not populated the 1NF and 2NF tables, which caused four RLS checks to compare zero rows. I fixed the seeder and re-ran the matrix to get 112/112.

I encountered SQL syntax errors that unit tests did not catch (summary queries and `average_order_value`). I fixed those by testing against real PostgreSQL and re-running the checks.

I also created a demo account and tested the deployed MCP server manually in Claude and ChatGPT, including pagination and order creation.

### Reflection

- **What I learned:** How Hyperdrive connects Workers to Postgres, why RLS needs both `USING` and `WITH CHECK`, and why unit tests alone aren't enough for SQL.
- **What was difficult:** Finding SQL errors the fake database didn't catch, fixing the seeder for RLS coverage, and understanding the owner vs. connector role separation.
- **What I want to learn next:** I want to understand how to use `EXPLAIN ANALYZE` for query performance and how to extend tenant isolation to dedicated databases for enterprise companies.