# Step 06: Production Data Tools on Neon

Live MCP URL: **https://learn-mcp-step-06.laiba-imran.workers.dev/mcp** (deployed 2026-12-03; unauthenticated request returns 401.)

## Project status

| Item | Status |
| --- | --- |
| Worker `learn-mcp-step-06` | Deployed; `BETTER_AUTH_SECRET` set as secret |
| D1 `learn-mcp-step-06-auth` | `0001_better_auth.sql` applied |
| Neon branch `step-06` | From `step-05`; migrations 0001–0006 applied |
| Neon branch `step-06-dev` | From `step-06`; migrations 0001–0006 applied |
| Connector role `stockroom_connector` | Created on both branches; `NOBYPASSRLS` |
| Hyperdrive `learn-mcp-step-06` | ID `b169ede2dd45426aac8375bbc87de778`; caching disabled |
| RLS data matrix | 112/112 checks on `step-06-dev` |
| Production schema/RLS audit | 48/48 checks on `step-06` |
| Business SQL testing | 52/52 checks (`scripts/verify-tools.mjs`) |
| Deployed OAuth + MCP testing | 33/33 checks; cross-company isolation tested |
| Tests | 8 files, 36 tests; typecheck and architecture checks passed |
| Claude and ChatGPT connectors | Both tested manually (schema, pagination, `create_order`) |

## How the system works

```
MCP client (Claude / ChatGPT)
   │  OAuth bearer token (Better Auth, D1)
   ▼
learn-mcp-step-06 Worker
   │  requireMcpAuth → userId + organizationId from verified token
   │  every business tool → forTenant(database, organizationId, fn)
   ▼
pg Client (one per tool call, closed in finally)
   │  env.HYPERDRIVE.connectionString
   ▼
Cloudflare Hyperdrive (caching disabled)
   │  connector role: stockroom_connector, NOBYPASSRLS
   ▼
Neon Postgres, branch step-06
   │  FORCE ROW LEVEL SECURITY reads app.tenant_id
   ▼
customers / categories / products / orders / order_items (+ staging, 2NF)
```

Security points:
- The Worker connects only through `env.HYPERDRIVE`; no `DATABASE_URL` secret is set. The owner connection string stays in `.dev.vars` for migrations, seeding, role creation and verification.
- No business tool accepts an organization ID. `forTenant()` receives the organization ID from the verified access token, re-checked against the `member` table.

## Hyperdrive setup

Used `pg` 8.16.3 through Hyperdrive. Each tool call creates a `Client`, runs the transaction, and closes it in `finally`; Hyperdrive manages real connections. Transactions (`BEGIN`/`COMMIT`/`ROLLBACK`) live in `src/database.ts`. Hyperdrive created with `--caching-disabled` because Hyperdrive can cache reads for 60 seconds without invalidation, risking cross-tenant leakage when tenant ID is set per transaction (book 19.9). Local dev uses `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` from `.dev.vars` (points at `step-06-dev`).

## Neon branches

| Branch | From | Purpose |
| --- | --- | --- |
| `step-06` | `step-05` | Hyperdrive + deployed Worker |
| `step-06-dev` | `step-06` | Local dev, migrations, seeding, RLS tests |

Branches are separate from graded `step-05`; no writes to step 05 branch. Database roles are branch-specific, so `stockroom_connector` was created on both branches.

## Database roles

- **Owner (`neondb_owner`):** migrations, seeding, RLS test data. Not used by Worker.
- **Connector (`stockroom_connector`):** Worker access; `LOGIN`, `NOBYPASSRLS`, `rolsuper=false`. SELECT/INSERT/UPDATE/DELETE only on the ten business tables; no CREATE, TRUNCATE, EXECUTE, or access to `step06_schema_migrations`. Created via `scripts/create-connector-role.mjs` (idempotent; skips missing schemas so it can run before/after migrations). Role created in SQL (not console/CLI/API) to avoid `neon_superuser` membership with `BYPASSRLS`. Password kept out of committed migrations; stored in git-ignored `.dev.vars`. Grants repeated in `db/migrations/0006_connector_privileges.sql` for fresh branches.

## Row-level security

`db/migrations/0005_row_level_security.sql` enables and forces RLS on all ten business tables with one policy per table:

```sql
CREATE POLICY tenant_isolation ON <t> FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
```

No `TO` clause (applies to every role). `current_setting(..., true)` returns NULL when unset, so reads return nothing and writes are rejected (fail-closed; verified: 0 rows without tenant, 120 with `demo-stockroom`). Migration ledger has no RLS/org_id and connector has no access. Indexes added: `(org_id, order_date DESC, order_id DESC)`, `(org_id, customer_id, order_date DESC)`, `(org_id, product_id, order_id)`.

## Tenant transaction

`src/tenant.ts` `forTenant()` is the only place that sets the tenant: `BEGIN`, `SELECT set_config('app.tenant_id', $1, true)` (transaction-local), tool queries, `COMMIT`/`ROLLBACK`. Throws `TenantContextMissingError` for empty/non-string org ID. Architecture check (`npm run check:architecture`) catches tenant set elsewhere, `DATABASE_URL` in src, global `Pool`, or direct RLS access in runtime code.

## MCP tools

Existing step 05 tools kept; new business tools added:

| Tool | Type | Verified |
| --- | --- | --- |
| `describe_schema` | Read-only | 10 tables, 20 constraints; no sales rows |
| `answer_business_question` | Read-only | 10 fixed parameterized questions; `top_products` returned 5 rows |
| `compare_designs` | Read-only | Flat vs 3NF in one transaction; `monthly_revenue` matched |
| `list_orders` | Read-only | Date/customer/product filters, limits, cursor pagination |
| `get_sales_summary` | Read-only | By month/product/customer; `totalGroups` and `truncated` checked |
| `create_order` | Write | Created order; invalid customer/duplicate product/future date rejected |
| `list_company_members` | Read-only | Admin-only, from step 05 |

`list_orders` pagination: cursor `base64url(YYYY-MM-DD|order_id)`, validated (`INVALID_CURSOR` if bad); reads `limit+1` to detect next page; default 25, max 100.

`create_order`: verifies customer and products belong to current company (`org_id = $1`); copies `products.catalog_price` into `order_items.unit_price`; single transaction. Errors: `INVALID_INPUT`, `CUSTOMER_NOT_FOUND`, `PRODUCT_NOT_FOUND`, `ORDER_WRITE_FAILED`. Foreign customer/product IDs return the same error as missing ones (no cross-tenant existence leak).

## Extra RLS security checks

| Risk | Protection | Test |
| --- | --- | --- |
| Distinguish another company's record from missing | Same `CUSTOMER_NOT_FOUND`/`PRODUCT_NOT_FOUND` | Unit test + live foreign customer ID |
| `SECURITY DEFINER` functions | Revoked from PUBLIC/connector; default privileges revoked | Matrix checks no executable `prosecdef` |
| Views | `security_invoker=true`; no materialized views | Matrix checks `pg_class.reloptions` |
| `TRUNCATE` | Revoked (RLS doesn't protect it) | Matrix checks permission false on all 10 tables |
| Hyperdrive caching | Disabled | `wrangler hyperdrive get` |
| Reused connections | Tenant setting transaction-local | Test checks `set_config`/transaction order |
| Sensitive data in logs | Logs only `{ event, code }` or `{ event, message }` | Code review + payload tests |
| Missing tenant filter in SQL | Every statement must include `org_id = $1` | `test/sql-scope.test.ts` checks 28 statements in `src/sql.ts` |

## Testing and results

Commands passed: `npm run typecheck`; `npm test` (8 files, 36 tests); `npm run check:architecture` (8 source files); D1 migration applied; role/migrate/role on dev and prod; `verify:rls` 112/112; production audit 48/48; `verify:tools` 52/52; deploy; live OAuth+MCP 33/33; cross-company isolation.

Unit tests (fake `TenantDatabase`) cover auth/authorization, tool responses, queries, transaction order/rollback, cursor pagination, invalid cursors, summary truncation, order creation, catalog price copy, duplicate product rejection, rollback on unknown product, and identical errors for missing/foreign customer IDs.

Real-DB testing via `scripts/verify-tools.mjs` runs SQL inside a transaction then rolls back; validated SQL validity, cursor continuation, filters, `total_groups`, catalog price copy, invalid quantities/repeated products, and clean rollback.

Problems found and fixed:
- Real SQL harness passed one param to every statement → separate param counts + savepoint per check.
- Summary query syntax error (nested `WITH`) → append report after source fragment.
- `average_order_value` syntax error → report as subquery.
- Connector password lost on empty `CONNECTOR_DB_PASSWORD=` → script replaces empty value.
- `db:role` failed before migration (missing schemas) → skip missing schemas, rerun after migration.
- Vitest pool needed local Hyperdrive string → `vitest.config.mts` loads `.dev.vars` with placeholder fallback.

Three SQL bugs (summary queries, `average_order_value`) were not caught by fake-DB unit tests; fixed by testing against real Postgres.

## RLS data matrix — 112/112

`scripts/verify-rls.mjs` creates temporary companies `rls-test-a`/`rls-test-b`, inserts rows into all ten business tables, runs checks, then deletes them. Checks: role attributes; permissions (no CREATE, required table perms, no TRUNCATE); security (no SECURITY DEFINER, unsafe views, materialized views, or migration ledger access); fail-closed without tenant; cross-company read/update/delete/insert isolation; data integrity. First run 108/112 because seeder had not populated 1NF/2NF tables (four checks compared zero rows). Fixed seeder to populate all ten tables; final 112/112.

## Planted bugs

| # | Change | Result | Lesson |
| --- | --- | --- | --- |
| 1 | `WITH CHECK (true)` on `public.customers` policy | Matrix 111/112; insert test failed; restored → 112/112 | Policy allowed inserting a row for another company |
| 2 | Query with/without `set_config` | 0 rows without tenant; 120 with `demo-stockroom` | Queries outside `forTenant` fail closed |
| 3 | Removed `WHERE o.org_id = $1` from `list_orders` | `test/sql-scope.test.ts` failed (missing filter) | RLS still hides other rows; separate SQL check needed |

All changes reverted; `grep -rn "WITH CHECK (true)" db/` returned no matches.

## Production branch audit — 48/48

Read-only checks on `step-06` (owner and connector roles): all 6 migrations recorded; all 10 business tables RLS enabled+forced with `app.tenant_id` in USING and WITH CHECK; connector has SELECT/UPDATE/DELETE but no TRUNCATE or CREATE; no migration ledger access; not superuser, no BYPASSRLS; 0 rows without tenant, 120 with `demo-stockroom`.

## Deployed Worker testing

Tested via plain HTTP requests (no browser automation or fake screenshots): sign-up + personal company, dynamic client registration, authorization, company selection (one company), consent, code generation, incorrect PKCE verifier rejected (400), token generation, `tools/list` (7 tools), all business tools. `create_order` created real order `ord-66e40eef-56cc-42d0-b49a-bd63b7b9ebe6`; invalid inputs returned expected codes. Cross-company: second company saw 0 orders/summary/answer rows and `CUSTOMER_NOT_FOUND` on write using first company's customer ID.

Demo account: `step06-demo@example.test` (password in git-ignored `.dev.vars` as `DEMO_ACCOUNT_PASSWORD`); company ID `OVlOstklHGADyKIJOmQFEBnCztdTXToJ`; 757 seeded rows copied from unchanged `demo-stockroom`.

## Manual testing with Claude and ChatGPT

Both clients connected via OAuth (`/sign-in`, select company, consent). Same prompts for schema, pagination and `create_order`:

| Check | Claude | ChatGPT |
| --- | --- | --- |
| `describe_schema` | 10 tables across public/staging/normalization_2nf, keys/constraints, no sales rows | — |
| Page 1 | 5 orders; newest `ord-66e40eef…` (2026-12-03); more available | 5 orders; more available |
| Page 2 | cursor used; `ord-116`..`ord-112`; no overlap | cursor used; `ord-117`..`ord-113`; no overlap |
| `create_order` (`cus-001`, today, 2×`prod-beans`) | `ord-59420565…`, total 1,440.00 from catalog price | `ord-869d13fb…`, total 1,440.00 |
| Confirmation | New order appeared in list | New order most recent |

Note: `list_orders` sorts by `order_date` then `order_id`, not insert time, so same-day orders order by ID. No delete/edit tool, so test orders remain; demo company now has 123 orders (original 120 unchanged).

Screenshots saved in folder:
- Claude: `claude.png`, `claude-orders-page-2.png`, `claude-create-order.png`
- ChatGPT: `chatgpt.png`, `chatgpt-orders-page-2.png`, `chatgpt-create-order.png`

Sign-in at `/sign-in`; account creation via Better Auth `/api/auth/sign-up/email`. Demo account already created.

## My Involvement and AI Assistance

Implementation (Hyperdrive, connector role, RLS, tenant transactions, pagination, order creation) written with AI. I created Neon branches, Hyperdrive config and ran connector role script; applied migrations and verification scripts; tested RLS matrix and planted three bugs; ran production audit; verified deployed Worker via HTTP including cross-company isolation; created demo account and manually tested in Claude and ChatGPT. Fixed seeder (1NF/2NF tables) for RLS coverage and SQL syntax errors found only against real Postgres.

## Reflection

- **What I learned:** How Hyperdrive connects Workers to Postgres, why RLS needs both `USING` and `WITH CHECK`, and why unit tests alone aren't enough for SQL.
- **What was difficult:** Finding SQL errors the fake database didn't catch, fixing the seeder for RLS coverage, and understanding owner vs. connector role separation.
- **What I want to learn next:** Using `EXPLAIN ANALYZE` for query performance and extending tenant isolation to dedicated databases for enterprise companies.
