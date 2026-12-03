# Step 06: production data tools on Neon

Live MCP URL: **https://learn-mcp-step-06.laiba-imran.workers.dev/mcp**
(deployed 2026-12-03; unauthenticated requests receive `401` and a JSON-RPC
`missing authorization header` error).

## Status at a glance

| Item | State |
| --- | --- |
| Step 06 Worker `learn-mcp-step-06` | **deployed**; `BETTER_AUTH_SECRET` set as a Worker secret |
| Step 06 D1 `learn-mcp-step-06-auth` | created; `0001_better_auth.sql` applied remotely |
| Neon branch `step-06` | created from `step-05`; migrations 0001–0006 applied |
| Neon branch `step-06-dev` | created from `step-06`; migrations 0001–0006 applied |
| Connector role `stockroom_connector` | created by SQL on **both** branches; `NOBYPASSRLS` |
| Hyperdrive configuration | `learn-mcp-step-06`, id `b169ede2dd45426aac8375bbc87de778`, **caching disabled** |
| `pg` through Hyperdrive | exercised against real Neon by the deployed Worker |
| Row-level security | applied on all ten tables on both branches, `ENABLE` + `FORCE` |
| RLS data matrix | **112/112 checks pass** on `step-06-dev` |
| Production schema/RLS audit | **48/48 checks pass** on `step-06` |
| Business SQL against real data | **52/52 checks pass** (`scripts/verify-tools.mjs`) |
| Planted bugs | all three demonstrated and reverted |
| Deployed OAuth + MCP tool run | **33/33 checks pass**; live cross-company isolation verified |
| `npm run typecheck`, `npm test`, `npm run check:architecture` | pass (8 files, 36 tests; 9 source files) |
| Claude / ChatGPT connector screenshots | **still manual** (see "Remaining manual step") |

## Architecture

```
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

Two boundaries matter:

1. **The Worker never holds a Neon URL.** `env.HYPERDRIVE` is the only database
   handle. The owner connection string exists only in `.dev.vars` for
   `npm run db:migrate`, `db:seed`, `db:role` and `verify:*`. No `DATABASE_URL`
   secret was set on the Worker.
2. **The tenant comes from the token, never from a tool argument.** No tool
   accepts an organization ID; `forTenant()` receives the ID that
   `resolveAuthorizationContext` resolved from the verified access token and
   re-checked against the `member` table.

## Hyperdrive

`pg` (8.16.3) is Cloudflare's recommended driver. Each tool call creates its own
`Client`, connects, runs one transaction, and closes in `finally`; there is no
module-level pool, because Workers forbid I/O across requests and Hyperdrive
already pools the real connections. `BEGIN`/`COMMIT`/`ROLLBACK` live in
`src/database.ts`; a thrown tool error rolls back and rethrows.

The deployed configuration:

```bash
npx wrangler hyperdrive create learn-mcp-step-06 \
  --connection-string="<connector role URL, step-06 branch>" --caching-disabled
```

`npx wrangler hyperdrive get b169ede2dd45426aac8375bbc87de778` reports:

```json
{
  "id": "b169ede2dd45426aac8375bbc87de778",
  "name": "learn-mcp-step-06",
  "origin": { "host": "ep-wandering-morning-bi0u1r61-pooler...", "port": 5432,
              "database": "neondb", "user": "stockroom_connector" },
  "origin_connection_limit": 20,
  "caching": { "disabled": true }
}
```

Why caching is disabled: Hyperdrive caches read results for 60 seconds and does
not invalidate them on writes. The tenant is a per-transaction setting, which a
query cache cannot see, so a cached page could be served to a different company
(book lesson 19.9). The origin user is the connector, not the owner.

Local development uses
`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` from `.dev.vars`,
pointing at `step-06-dev`. `vitest.config.mts` loads it for the Cloudflare test
pool (the tests still inject a fake database and open no connection).

## Neon branches

| Branch | Created from | Used by |
| --- | --- | --- |
| `step-06` | `step-05` | Hyperdrive → deployed Worker |
| `step-06-dev` | `step-06` | local `wrangler dev`, migrations, seed, RLS matrix |

Both are separate from the graded `step-05` branch, which was never migrated or
written to. No third branch was created, and no branch was deleted.

Roles are branch-scoped in Neon, so `stockroom_connector` exists on both
branches with the same password (`CONNECTOR_DB_PASSWORD` in `.dev.vars`).

## Owner and connector roles

- **Owner** (`neondb_owner`): migrations, seeding, the matrix's test fixtures.
  Never used by the Worker.
- **Connector** (`stockroom_connector`): `LOGIN`, **`NOBYPASSRLS`**, `rolsuper =
  false`, no `CREATE` on `public`/`staging`/`normalization_2nf`, no `TRUNCATE`,
  no function `EXECUTE`, no access to `public.step06_schema_migrations`. Only
  `SELECT/INSERT/UPDATE/DELETE` on the ten business tables.

The role is created by `scripts/create-connector-role.mjs` with **SQL**, not
through the Neon console or API: a console/CLI/API role joins `neon_superuser`,
which carries `BYPASSRLS`, and Postgres then ignores every policy silently. The
script is idempotent, generates the password if `CONNECTOR_DB_PASSWORD` is not
set (and overwrites an empty placeholder, so a generated password is never
lost), stores it only in the git-ignored `.dev.vars`, and prints role attributes
— never the password. It skips schemas that do not exist yet, so it can run
before the first migration and again afterwards to grant on the new tables. The
same grants are repeated in `db/migrations/0006_connector_privileges.sql` so a
fresh branch converges.

Why the password is not in a migration: migrations are committed. The DDL that
needs no secret (policies, grants, revokes) is a migration; the `CREATE ROLE`
with its password is a script. The role is still created in SQL, never through
the console.

## Row-level security

`db/migrations/0005_row_level_security.sql` applies, to all ten business tables
(`staging.flat_sales`, `staging.flat_sales_1nf`, the three `normalization_2nf`
tables, and `public.customers/categories/products/orders/order_items`):

```sql
ALTER TABLE <t> ENABLE ROW LEVEL SECURITY;
ALTER TABLE <t> FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON <t>
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
```

- No `TO` clause: the policy applies to every role, so it is a second guard, not
  a connector-only decoration.
- `current_setting(..., true)` is `NULL` when nothing is set, so the comparison
  is `NULL`: reads return nothing and writes are refused. It fails closed
  (measured: 0 rows with no tenant, 120 with `demo-stockroom`).
- `public.step06_schema_migrations` is infrastructure, has no `org_id`, and the
  connector is revoked from it.
- Indexes for the new tools: `(org_id, order_date DESC, order_id DESC)`,
  `(org_id, customer_id, order_date DESC)`, `(org_id, product_id, order_id)`.

`FORCE` also applies the policies to the owner when it does not bypass RLS. The
scripts set the tenant in every transaction regardless, and the role that
enforces isolation for the Worker is the connector, which has no bypass.

## Tenant transaction

`src/tenant.ts`:

```ts
forTenant(database, organizationId, async (tx) => {
  // BEGIN
  // SELECT set_config('app.tenant_id', $1, true)
  // ... tool queries ...
  // COMMIT
});
```

`true` makes the setting transaction-local, so a pooled connection cannot carry
one company's tenant into the next call. An empty or non-string organization ID
raises `TenantContextMissingError` before a transaction is opened. `forTenant` is
the only place in `src/` that sets the tenant — `npm run check:architecture`
fails if any other file does, if `src/` mentions `DATABASE_URL`, if a global
`Pool` appears, or if runtime code touches row-level security.

## Tools

| Tool | Kind | Verified against the deployed Worker |
| --- | --- | --- |
| `describe_schema` | read-only | 10 tables, 20 constraints, no sales rows |
| `answer_business_question` | read-only | ten fixed parameterized questions (`top_products` returned 5 rows) |
| `compare_designs` | read-only | flat vs 3NF inside one transaction (`monthly_revenue` matched) |
| `list_orders` | read-only | date range, customer, product, `limit` 1–100 (default 25), keyset cursor; page 1 → cursor → distinct page 2 |
| `get_sales_summary` | read-only | by `month` / `product` / `customer`, `totalGroups`, `truncated` (3 of 12 months) |
| `create_order` | write | wrote `ord-66e40eef-…`; rejects unknown customer, duplicate product line, far-future date |
| `list_company_members` | read-only | unchanged Step 05 tool, admin only |

`list_orders` encodes its cursor as base64url(`YYYY-MM-DD|order_id`), validates
it strictly, and returns `INVALID_CURSOR` rather than a database error (verified
live with `cursor: "not-a-cursor"`). It reads `limit + 1` rows to know whether
more exist, and never returns more than 100.

`create_order` validates the customer and every product with
`org_id = $1 AND …` lookups, copies `products.catalog_price` into
`order_items.unit_price`, writes the order and its lines in one transaction, and
returns stable codes only: `INVALID_INPUT`, `CUSTOMER_NOT_FOUND`,
`PRODUCT_NOT_FOUND`, `ORDER_WRITE_FAILED`. A customer that does not exist and a
customer owned by another company produce the **same** payload.

## RLS gap protections

| Gap | Protection | Check |
| --- | --- | --- |
| Another company's row vs a missing row | identical `CUSTOMER_NOT_FOUND` / `PRODUCT_NOT_FOUND` payloads | unit test compares two payloads; live test proves `CUSTOMER_NOT_FOUND` for a foreign customer id |
| `SECURITY DEFINER` | revoked from `PUBLIC` and connector, default privileges revoked | matrix: no executable `prosecdef` function in our schemas |
| Views | must be `security_invoker=true`; materialized views fail | matrix queries `pg_class.reloptions` |
| `TRUNCATE` | explicitly revoked (RLS does not apply to it) | matrix: `has_table_privilege(..., 'TRUNCATE')` false for all ten tables |
| Hyperdrive cache | configuration-level `--caching-disabled` | `wrangler hyperdrive get` → `caching.disabled: true` |
| Connection reuse | `set_config(..., true)` is transaction-local | `forTenant` test asserts the parameter and the BEGIN/COMMIT order |
| Rows in logs | only `{ event, code }` / `{ event, message }`; tool errors carry codes | code review + error payload tests |
| Missing query predicate | explicit `org_id = $1` in every statement | `test/sql-scope.test.ts` reads `src/sql.ts` (28 statements) |

## Testing

### Commands that ran and passed

| Command | Result |
| --- | --- |
| `npm run typecheck` (`wrangler types && tsc`) | pass |
| `npm test` | **8 files, 36 tests pass** |
| `npm run check:architecture` | pass (9 source files) |
| `npx wrangler d1 migrations apply learn-mcp-step-06-auth --remote` | `0001_better_auth.sql` applied |
| `npm run db:role` / `db:migrate` / `db:role` again (dev) | role created, 0001–0006 applied |
| `npm run verify:rls` (dev) | **112/112 checks pass** |
| prod: `db:role:prod`, `db:migrate:prod`, `db:role:prod` | role created, 0001–0006 applied |
| production schema/RLS audit (ad-hoc owner+connector queries) | **48/48 checks pass** |
| `npm run verify:tools` (dev, real SQL) | **52/52 checks pass** |
| `npm run deploy` | deployed `learn-mcp-step-06` |
| Live deployed run (OAuth + MCP, scripted) | **33/33 checks pass** |
| Live cross-company probe (second company) | 0 orders, 0 summary groups, 0 answer rows, `CUSTOMER_NOT_FOUND` on a foreign write |

The 36 unit tests cover OAuth and authorization, tool payloads, the fixed
business queries, `forTenant` ordering and rollback, cursor paging, invalid
cursor, summary truncation, `create_order` success with copied catalog prices,
duplicate-line rejection, unknown-product rollback (no INSERT executed), and the
identical not-found payload. They use a fake `TenantDatabase`.

`scripts/verify-tools.mjs` (new) runs the real statements from `src/sql.ts`
against `step-06-dev` as the connector, inside a transaction it always rolls
back. It proves the SQL parses on Postgres, that keyset paging continues
strictly older, that each filter narrows correctly, that summaries report
`total_groups`, that `create_order` copies the catalog price, that a repeated
line and a zero quantity are rejected by the schema, and that rollback leaves
nothing behind.

### Defects found by running the real database (and fixed)

| Symptom | Cause | Fix |
| --- | --- | --- |
| `list_orders`-style arity errors in the harness | harness passed one parameter to every statement | per-statement parameter counts with a savepoint per check |
| `syntax error at or near ")"` on summaries | `WITH sales AS (${NORMALIZED_SOURCE})` wrapped a fragment that already starts with `WITH` | append the report after the source fragment |
| `syntax error at or near "WITH"` on `average_order_value` | the report opened a second `WITH` after the source CTE | the report is now a subquery |
| Connector password lost | `.dev.vars` had an empty `CONNECTOR_DB_PASSWORD=` and the script only appended when absent | overwrite an empty key |
| `db:role` failed on an unmigrated branch | grants on schemas that did not exist yet | skip missing schemas, re-run after migrating |
| Vitest pool refused to start after adding the binding | Cloudflare pool demands a Hyperdrive local connection string | `vitest.config.mts` loads `.dev.vars`, with a placeholder fallback |

The first three would have reached production: the two summary tools and
`answer_business_question("average_order_value")` were broken SQL that the fake
database could not reveal.

## Data matrix (`scripts/verify-rls.mjs`) — 112/112 on `step-06-dev`

Two throwaway companies `rls-test-a` / `rls-test-b` are seeded (one row in each
of the ten tables), checked, and deleted:

1. role: exists, `rolbypassrls = false`, `rolcanlogin = true`, `rolsuper = false`
2. privileges per schema: no `CREATE`; per table: SELECT/INSERT/UPDATE/DELETE
   granted, `TRUNCATE` revoked (50 checks)
3. gaps: no reachable `SECURITY DEFINER`; no view without `security_invoker`; no
   materialized view; migration ledger hidden
4. fail-closed: a connector transaction with **no** tenant set sees 0 orders
5. per table: A sees all of its own rows; A cannot read B; A cannot update B; A
   cannot delete B; A cannot insert for B (expects SQLSTATE `42501`)
6. B's rows are still intact afterwards in every table

The first run reported 108/112 because the seeder left the 1NF/2NF tables empty,
so "B's rows are still intact" compared 0 with 0. The seeder now fills all ten
tables, which makes those four assertions real (and makes the cross-tenant checks
run against non-empty tables).

## Planted bugs → which check catches them

| # | Planted change | Observed result | Why |
| --- | --- | --- | --- |
| 1 | `ALTER POLICY tenant_isolation ON public.customers WITH CHECK (true)` | matrix dropped to **111/112**, `FAIL A cannot insert a row for B`; restored → 112/112 | the policy admits a row for another company |
| 2 | same query with and without `set_config` | connector saw **0 rows** with no tenant, **120** with `demo-stockroom` | a query outside `forTenant` fails closed |
| 3 | removed `WHERE o.org_id = $1` from `list_orders` | `vitest run test/sql-scope.test.ts` failed: `expected [ 'list_orders' ] to deeply equal []`; restored → pass | RLS still hides B, so only reading the SQL catches it |

A policy with **no** `WITH CHECK` would *not* leak: PostgreSQL then checks new
rows with `USING`, which is why bug 1 is specifically `WITH CHECK (true)`.

All three were reverted; the database is back to 112/112 and the SQL check
passes. `grep -rn "WITH CHECK (true)" db/` finds nothing.

## Production branch audit — 48/48 on `step-06`

Read-only checks as owner and connector: six migrations recorded; for all ten
tables `relrowsecurity` and `relforcerowsecurity` true and a policy whose `USING`
and `WITH CHECK` both reference `app.tenant_id`; connector SELECT/UPDATE/DELETE
without `TRUNCATE`; no `CREATE` on any schema; ledger hidden; `NOBYPASSRLS`
non-superuser; 0 rows without a tenant and 120 for `demo-stockroom`.

## Deployed verification

Scripted with plain HTTP against the live Worker (no browser automation, no
fabricated screenshots): sign-up → personal company provisioned → dynamic client
registration → authorize → company selection page (exactly one company listed)
→ consent → authorization code → wrong PKCE verifier rejected (400) → token →
`tools/list` (7 tools) → every business tool. `create_order` wrote a real order
(`ord-66e40eef-56cc-42d0-b49a-bd63b7b9ebe6`) and the invalid-input paths returned
their stable codes. A second, brand-new company saw 0 orders, 0 summary groups
and 0 answer rows, and could not write with the seeded company's customer id.

Demo account created for manual use: **`step06-demo@example.test`**; its password
is in `.dev.vars` as `DEMO_ACCOUNT_PASSWORD` (git-ignored) and is not written
anywhere else. Its company id is `OVlOstklHGADyKIJOmQFEBnCztdTXToJ` and holds 757
seeded demo rows (the seed copies `demo-stockroom`, which stays untouched).

## Remaining manual step: Claude and ChatGPT connectors

The two screenshots cannot be produced without a human browser sign-in, so they
are not in this folder and nothing here claims they were taken.

1. In Claude (Settings → Connectors → Add custom connector) or ChatGPT (Settings
   → Connectors → Advanced → Developer mode), use the URL
   `https://learn-mcp-step-06.laiba-imran.workers.dev/mcp`.
2. The client registers itself and opens the sign-in page. Sign in as
   `step06-demo@example.test` (password in `.dev.vars`), choose the company, and
   accept the consent page.
3. Ask a question that forces a tool call, for example "list my 5 most recent
   orders", then "what were my top products by revenue?", then "create an order
   for cus-001 tomorrow with 2 of prod-beans".
4. Save the screenshots as `claude.png` and `chatgpt.png` in this folder.

The sign-in page is `/sign-in`; the account must already exist, because the
Worker exposes a sign-in form only (accounts are created through the Better Auth
`/api/auth/sign-up/email` endpoint). The demo account above already exists.

## Reflection

- **What I learned:** how a Worker reaches Postgres safely — a pooled connection
  through Hyperdrive, one transaction per tool call, a company set only for that
  transaction, and policies in the database rather than trust in every `WHERE`.
- **What was hard and how I got past it:** the Step 05 HTTP driver and
  `DATABASE_URL` had to become a pooled `pg` client with no owner credential in
  the Worker, and the owner/connector split had to be created in SQL because a
  console-created role silently bypasses row-level security. Running the real
  statements, not just the unit tests, then exposed two summary queries and one
  report that were invalid SQL — a reminder that a fake database proves logic,
  never syntax.
- **What I will learn next on my own:** how to read `EXPLAIN ANALYZE` for the
  paginated queries, and how to extend this isolation model to a dedicated
  database per enterprise company.
