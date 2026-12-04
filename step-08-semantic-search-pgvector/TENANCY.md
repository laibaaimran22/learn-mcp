# TENANCY.md — Multi-Tenant Architecture Decision Record

## 1. Isolation Model Comparison

We compared three isolation models for customer data:

### 1A. Shared Schema with PostgreSQL Row-Level Security (RLS)

**How it works:** All tenants share the same physical tables, but RLS policies ensure each tenant can only see/modify its own rows via `org_id`. The tenant context is set per-transaction with `set_config('app.tenant_id', $1, true)`.

**Isolation:** Good enough for ordinary business data, and layered. PostgreSQL applies the policy to every statement, so a query that forgets `WHERE org_id = …` still returns only the current tenant's rows; the setting itself is transaction-local, so a pooled connection cannot carry one company's identity into the next request. Defence in depth: the queries also filter on the tenant column and pass it as a parameter, so the application is not relying on RLS alone.

**Cost:** $0 additional. One Neon database serves all tenants. Free tier: 1 database, 5M rows read/100k written per day, 5 GB storage.

**Migrations:** One migration suite runs against the shared database. The `public.step06_schema_migrations` ledger tracks which migrations have been applied. New migrations are numbered sequentially (0007, 0008, ...) and applied once to the shared branch.

**Backups:** One automated backup policy for the single database.

**Compliance:** Meets most B2B requirements. RLS is a PostgreSQL feature — no additional infrastructure needed.

**Noisy neighbours:** One tenant's heavy queries can affect others on a shared PostgreSQL instance. Mitigation: connection pooling, query timeout, and for enterprise customers, a dedicated database.

**Why shared RLS is the default:** Most SMB customers don't need stronger isolation. Shared schema keeps migrations simple, cost minimal, and deployment single-source. The step 06 foundation already has RLS enabled, and shared RLS is the natural extension.

---

### 1B. Schema Per Tenant

**How it works:** Each tenant gets its own schema within the same PostgreSQL database. Tables are namespaced (e.g., `tenant_123.orders`, `tenant_123.customers`). RLS policies can be per-schema or per-table.

**Isolation:** Strong. Schemas physically separate data at the database level. A `SELECT` without schema qualification won't cross tenants.

**Cost:** Higher. Neon free tier limits to 10 databases. Each tenant schema requires its own Neon database or schema management.

**Migrations:** Must run against every tenant schema. A migration script needs to detect or create schemas, then apply the same SQL to each. This complexity is why we chose shared RLS by default.

**Backups:** Per-database backup policies.

**Compliance:** Strong isolation can help with certain compliance regimes, but at significant operational cost.

**Noisy neighbours:** Minimal — each schema is isolated. However, Neon's branching model makes per-tenant schemas less natural.

**Why we skipped this:** Migration complexity is too high for a bootcamp step. Each new tenant would require schema creation and migration re-application. Not practical for the step's scope.

---

### 1C. Database (Neon Project) Per Tenant

**How it:** Each tenant gets its own Neon project (separated from the main project). Each project has its own databases, branches, and Hyperdrive configs.

**Isolation:** Strongest. Complete physical data separation. No cross-tenant possible without explicit multi-project coordination.

**Cost:** Much higher. Neon Free: 100 projects, 10 branches per project, 100 CU-hours/project/month. Each enterprise customer consumes a full project.

**Migrations:** Run independently per project. The same migration numbers (0001-0006 already exist in step-06) are applied to each enterprise project's database. New migrations must be deployed to all enterprise projects.

**Backups:** Per-project backup policies.

**Compliance:** Best for strict data residency or regulatory requirements (financial, health). Each project can have its own connection parameters and access controls.

**Noisy neighbours:** None. Each project is fully isolated.

**Why enterprise uses a dedicated database:** Enterprise customers paying significant fees typically require stronger guarantees. Their data may have compliance requirements that shared RLS cannot satisfy. A dedicated Neon branch/database gives them their own sign-in, own database, and own Hyperdrive config.

**Why a Neon branch instead of a separate project:** A Neon *branch* is lighter than a full project. Branches share the underlying storage and are created instantly. They inherit the migration ledger from the parent branch. A separate Neon project would require its own D1 auth database, its own KV namespace, and more overhead. Branches let us say: "enterprise gets its own database, but within the same Neon project, sharing the same account limits and simplifying setup."

**Free-tier fit:** Neon Free allows 10 branches per project. Step 07 adds three: `step-07` (shared production), `step-07-dev` (development and tests) and `step-07-enterprise` (enterprise). The inherited `step-06` branch already exists and is left untouched, so four branches are in use, within the free limit.

---

## 2. Decision: Shared RLS for Most, Dedicated DB for Enterprise

**Default tier: Shared schema with PostgreSQL RLS.**
- All standard (SMB) companies share the `public` schema with RLS.
- Tenant context comes from the verified token via `set_config('app.tenant_id', $1, true)` per transaction.
- The connector role `stockroom_connector` has `NOBYPASSRLS` — it cannot bypass row-level security.
- Migrations run once to the shared database; the `public.step06_schema_migrations` ledger tracks progress.
- Cost: one Neon database, within free-tier limits.

**Enterprise tier: Dedicated Neon database.**
- Enterprise customers get their own Neon branch (`step-07-enterprise`), cloned from `step-07`.
- Their branch has its own Hyperdrive config with query caching disabled (cached answers could be served to a different company).
- The same migrations are applied to their database; the ledger table name stays `public.step06_schema_migrations` because the branch inherits the history.
- Cost: one additional Neon branch. Free tier allows 10 branches/project; we use 4 of 10.
- These customers have their own sign-in (Better Auth organization plugin) and own database connection.

**Tenant routing:**
- On every MCP request, `resolveAuthorizationContext()` takes `organizationId` and `role` from the verified access token, then re-reads the `member` row in D1 and joins `organization` to get `tier`. A membership that no longer exists is rejected with 403 before any tool runs.
- `resolveTenant()` turns that into `{ orgId, userId, role, tier }`. Nothing in this object comes from a tool argument.
- `forTenant(database, organizationId, work)` sets `app.tenant_id` transaction-local with a bound parameter.
- Shared tier → `HYPERDRIVE` (Neon `step-07`, shared tables behind RLS).
- Enterprise tier → `HYPERDRIVE_ENTERPRISE` (Neon `step-07-enterprise`).
- The tier is read from `organization.tier` in the D1 auth database, defaulted to `'shared'` and normalised on read, so an unknown value can never reach the enterprise branch by accident. Moving a company to enterprise is a deliberate operator `UPDATE` after its branch exists.

**KV caching limitations:**
- Workers KV is eventually consistent (up to 60s).
- Per-company settings are cached under tenant-scoped keys (`org:<orgId>:settings`).
- On update, the cache is invalidated (written through to Neon first, then KV cleared).
- RLS protection must not rely on KV — always use the database with the tenant context set.

**Invitation and member flow (as implemented):**
- `invite_member` (admin-only) writes a `pending` invitation row through Better Auth's database adapter, for the company the caller's token already speaks for. It refuses an address that is already a member (`ALREADY_A_MEMBER`).
- The server sends no email, so the invitee learns of the invitation out-of-band. They open `/accept-invitation?id=<invitationId>` while signed in as the invited address; that page calls Better Auth's `acceptInvitation` with the browser session, and Better Auth re-checks the recipient email, the pending status and the expiry before creating the membership.
- Without a session the page answers 401; for a signed-in account whose email does not match, Better Auth refuses and the page answers 403.
- `remove_member` (admin-only) takes an **email**, never a user or company id, and resolves it only inside the verified company, so an address that belongs to another company's member is `MEMBER_NOT_FOUND`. An admin removing their own address is refused (`INVALID_INPUT`).

**Security limitations:**
- RLS only active when `app.tenant_id` is set. A query without the tenant context sees no rows (fails closed) or all rows (depends on configuration).
- The connector role `stockroom_connector` does NOT have `BYPASSRLS`.
- KV can be stale by up to 60 seconds — always write through to Neon first.
- A model that supplies `org_id` directly in tool input cannot be trusted — the company must come from the verified token.
- If a user's token is compromised, the attacker can access any company the user is a member of — there is no IP-based restriction.
- Row-level security does not cover functions, views or triggers unless they are defined to respect it; this step adds none. The `check-architecture.mjs` guard covers a different boundary: it fails a build that calls `set_config` outside `tenant.ts`, references an owner `DATABASE_URL`, creates a global `Pool`, or changes RLS at run time.

---

## 3. Tenant Context & Routing Architecture

```
Every request flow:

1. OAuth sign-in → Better Auth sets session + active organization
2. Organization selection page → user picks which company to use
3. resolveTenant() reads: userId, organizationId, role, tier from token + DB
4. forTenant(db, orgId, ...) sets app.tenant_id = orgId transaction-local
5. Every tool query implicitly filters by org_id via RLS (app.tenant_id)
6. Results carry org_id so KV keys can be scoped
7. Response: tenant-aware data only

Tenant module exports:
- resolveTenant(ctx): { orgId, userId, role, tier } — from verified token only
- tenantKey(ctx, ...parts): returns `org:<orgId>:...` for KV, Durable Object, etc.
- tenantObjectName(ctx): returns Durable Object name org:<orgId>:...
- TenantEnvelope: { orgId, userId, requestId } — carried with background messages

Database routing:
- Shared tier → shared Hyperdrive config → shared Neon DB → RLS per transaction
- Enterprise tier → enterprise Hyperdrive config → enterprise Neon branch → dedicated DB
- Tools don't know which tier they use; the router decides based on the tenant's tier
```

## 4. KV Consistency

- Settings cached in KV under `org:<orgId>:settings`
- On `update_company_settings`: write to Neon first, then `KV.delete(key)` to invalidate
- Read path: KV first (fast), fall back to Neon if miss or stale
- Worst case: 60s eventual consistency — acceptable for business settings like currency, fiscal year

## 5. Security Limitations (Documented)

- RLS requires `app.tenant_id` to be set per-transaction. `current_setting('app.tenant_id', true)` returns NULL when it is not set, every comparison is NULL, and the query returns no rows — it fails closed rather than open. `npm run verify:rls` asserts this against the real database.
- Connector role has `NOBYPASSRLS` — cannot bypass row-level security
- KV eventually consistent — always write-through to Neon first
- Model-supplied org_id or user_id cannot be trusted — must come from verified token
- Compromised token → access to any company the user is a member of (no additional transport security)
- No IP-based restrictions or geo-fencing in this step
- Cross-tenant tests prove isolation; any leak fails the suite immediately

## 6. What Step 07 Actually Implements

| Piece | Where |
|---|---|
| Tenant context, key helpers, RLS transaction | `src/tenant.ts` (`resolveTenant`, `tenantKey`, `tenantObjectName`, `forTenant`, `TenantEnvelope`) |
| Tier-based database routing | `src/database.ts` (`createDatabase(tier)`, `resolveConnectionString`) |
| Verified role + tier per request | `src/index.ts` (`resolveAuthorizationContext`) |
| The company tools | `src/business-tools.ts` (members written through `auth.$context.adapter`) |
| Invitation acceptance page | `src/index.ts` (`/accept-invitation`, `auth.api.acceptInvitation`) |
| Settings table, RLS policy, connector grants | `db/migrations/0007_company_settings.sql` |
| `organization.tier` | `migrations/0002_organization_tier.sql` (D1) |
| Settings KV cache | binding `SETTINGS`, keys `org:<orgId>:settings`, 300 s TTL |
| Tenancy tests | `test/cross-tenant.test.ts`, `test/permissions.test.ts`, `test/isolation.test.ts`, `test/tenant.test.ts` |

Company settings live in Neon and are cached, not duplicated: a cache miss
re-reads Neon inside the tenant transaction, and a write goes to Neon first and
then refreshes only that company's key. The cache holds no authority of its own.

## 7. Test Results

Results from this implementation, run in `step-07-multi-tenancy`:

| Check | Command | Result |
|---|---|---|
| Types | `npm run typecheck` | exit 0 |
| Architecture guard | `npm run check:architecture` | passed (9 source files) |
| Suite, including `test/tenancy/` | `npm test` | 76/76 passing in 12 files |
| Member administration against real Better Auth tables | `test/tenancy/member-administration.test.ts` | remove by email, cross-company refusal, self-removal, invitation acceptance page |
| RLS matrix as the connector role (real Postgres, `step-07-dev`) | `npm run verify:rls` | 116/116 checks passed |
| Tool SQL: pagination, filters, summaries, order writes | `npm run verify:tools` | 52/52 checks passed |
| Live two-company isolation, deployed Worker | two tokens, two companies | each saw only its own settings and company |
| Live tier routing | Company A shared, Company B enterprise | A's row in the `step-07` branch, B's row in `step-07-enterprise` |
| Live injected organization id | update with another company's id | ignored: the caller's own row changed, the other company's did not |
| Live KV keys | `org:<orgId>:settings` | two distinct keys, one per company |
| Live membership removal | member row deleted, next call | 403 `A current organization membership is required.` |
| Live shared vs dedicated routing | same tool, two tiers | shared row `2/50000`, enterprise row `3/777`, KV cache verified empty |

The negative tests are the ones that matter: a guessed order id, a note or
resource URI from another company, a KV key built by hand, a query whose `WHERE`
clause was removed (RLS still blocks it), picking a company the user is not a
member of, and calling a tool after removal. Every one of them must fail.

## 8. Revision History

| Revision | Date | Change |
|----------|------|--------|
| 1.0 | 2026-12-03 | Initial decision record |
| 1.1 | 2026-12-04 | Corrected the RLS isolation and fail-closed wording, fixed the branch count, documented `organization.tier` as the source of the verified tier, and recorded what the step actually implements |