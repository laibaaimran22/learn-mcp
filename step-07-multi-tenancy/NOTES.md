Live MCP URL: https://learn-mcp-step-07.laiba-imran.workers.dev/mcp

# Step 07 notes

## Status

Deployed and verified live. Version `09c93906-0f68-45a5-838d-d7e57ee39ea7` (2026-12-04), with email-based `remove_member`, Better Auth adapter writes and `/accept-invitation` page. Remote D1 migrations `0001_better_auth.sql` and `0002_organization_tier.sql` applied to `learn-mcp-step-07-auth` (17 tables; `organization.tier` TEXT NOT NULL DEFAULT 'shared'). `BETTER_AUTH_SECRET` is a Worker secret. Endpoint answers 401 unauthenticated and 12 tools when authorized.

Neon: all three branches carry seven migrations with `company_settings` under forced RLS, each has `stockroom_connector`, and both Hyperdrive configs exist with caching disabled and are bound in `wrangler.jsonc`.

Screenshots captured for both clients, showing cross-company refusal and real data:
- `claude.png` — Claude as Company A: `list_my_companies` (one company), `get_company_settings` (USD/1/0), `remove_member` for Company B's email returned `MEMBER_NOT_FOUND`; nothing removed.
- `chatgpt.png` — ChatGPT did the same three calls with the same result, then `list_company_members` showed only the single Company A member.

Claude's free plan allows one custom connector, so adding Step 07 replaced the Step 06 connector.

## Architecture

### Shared vs enterprise tenants

- **Shared tier (default):** all standard companies share one PostgreSQL database with RLS. Each request sets `app.tenant_id` transaction-local via `set_config('app.tenant_id', $org_id, true)`; PostgreSQL RLS filters rows so each company sees only its own data. Connector role `stockroom_connector` has `NOBYPASSRLS`.
- **Enterprise tier:** own Neon branch (`step-07-enterprise`) with a dedicated database. Same tool interface, no cross-tenant access. Query caching disabled on enterprise Hyperdrive.

### Tenant context flow

1. OAuth sign-in → Better Auth sets session + active organization.
2. User selects company (organization selection page).
3. `resolveTenant()` reads verified token: `orgId`, `userId`, `role`, `tier`.
4. `forTenant(database, orgId, work)` sets `app.tenant_id` per transaction.
5. Every tool query filters by `org_id` via RLS.
6. Results carry `org_id` so KV keys can be scoped.

### Database routing

- Shared tier: shared Hyperdrive → shared Neon DB → RLS per transaction.
- Enterprise tier: enterprise Hyperdrive → enterprise Neon branch → dedicated DB.
- Tools don't know which tier they use; router decides from tenant's `tier` column.

### KV caching

- Settings cached under `org:<orgId>:settings`, TTL 300s.
- Read: KV first; on miss read Neon inside tenant transaction and refill.
- Write: Neon first (inside tenant transaction), then overwrite that company's key. No other company's key touched.
- KV is only a cache; if stale/empty, answer still comes from Neon behind RLS, so a stale cache cannot cross the tenant boundary.

### Security model

- RLS requires `app.tenant_id` set per transaction.
- Connector role `NOBYPASSRLS` cannot bypass row-level security.
- KV eventually consistent; always write-through to Neon first.
- Model-supplied `org_id`/`user_id` cannot be trusted; must come from verified token.
- Compromised token grants access to any company the user belongs to; no extra transport security.
- Cross-tenant tests prove isolation; any leak fails the suite.

### Migrations

Two separate sets:
- **Neon** (`db/migrations/`, `npm run db:migrate`): 0001–0006 from Step 06 unchanged (ledger keeps old name `public.step06_schema_migrations` because the branch is cloned). `0007_company_settings.sql` new: `public.company_settings` keyed by `organization_id`, with ENABLE/FORCE RLS and same `tenant_isolation` policy, plus connector grants. Run on `step-07-dev` first, then `step-07` and `step-07-enterprise` with `--production`/`--enterprise`. Enterprise inherits ledger from parent, so no migration applied twice.
- **D1** (`migrations/`, Better Auth tables, `wrangler d1 migrations apply`): `0001_better_auth.sql` creates auth/organization/OAuth tables. `0002_organization_tier.sql` adds `organization.tier` ('shared' default), where verified tenant tier is read on every request.

### Invitation acceptance

- A signed-in user whose verified email matches the invitation email can accept and join the company.
- Server does not send emails; user must receive invitation out-of-band.
- On acceptance, Better Auth `addMember` called within tenant context; session updated to selected organization.
- If emails don't match, invitation rejected.

## What I implemented

### Tenant context module (`src/tenant.ts`)

- `resolveTenant(ctx)` → `{ orgId, userId, role, tier }` from verified auth token.
- `tenantKey(ctx, ...parts)` → `org:<orgId>:...` KV key.
- `tenantObjectName(ctx)` → `org:<orgId>:user:<userId>` Durable Object name.
- `forTenant(database, organizationId, work)` → transaction with `set_config('app.tenant_id', $1, true)`.
- `TenantContextMissingError` → thrown when no company context.
- `TenantEnvelope` → carries `orgId`, `userId`, `requestId` with background messages.

### Company tools (`src/business-tools.ts`)

- `list_my_companies` — lists companies the signed-in user belongs to (`member` joined to `organization`), keyed on verified user id.
- `get_company_settings` — currency, fiscal year start, sales threshold; KV first, Neon on miss.
- `update_company_settings` — admin-only; reads current row, upserts only sent fields, refreshes that company's cache entry.
- `invite_member` — admin-only; writes pending `invitation` row for the company the token speaks for (no organization argument), expires in 7 days, inviter is verified caller.
- `remove_member` — admin-only; deletes `member` row inside verified company; admin cannot remove themselves.

Role checks read `role` from verified membership row resolved during authorization. Tools take no organization id, so nothing for the model to spoof; a call with no verified company returns `TENANT_CONTEXT_MISSING`.

### Security features

- Admin verification on `update_company_settings`, `invite_member`, `remove_member`.
- Only `role = 'admin'` performs administrative operations.
- RLS ensures cross-tenant isolation at PostgreSQL level.
- Tenant context must come from verified authentication, never tool arguments.

## Infrastructure

1. D1 `learn-mcp-step-07-auth` (`06edbd59-fff8-41a8-9d30-b28e69994245`), created earlier.
2. KV namespace `step07-settings`, id `13b4c82664254e0cbfc079dbf083bcf8`, bound as `SETTINGS` (new; Step 04's `NOTES` namespace untouched).
3. Neon branches (3, free 10-branch limit), all cloned from `step-06`: `step-07` (shared production), `step-07-dev` (dev/tests), `step-07-enterprise` (enterprise). All report six inherited migrations in `public.step06_schema_migrations`.
4. Connector role `stockroom_connector` (LOGIN, NOBYPASSRLS, no CREATE/TRUNCATE, migration ledger hidden) and migration `0007_company_settings.sql` applied on all three branches (dev first, then production/enterprise). Each branch reports 7 migrations and `company_settings` with RLS enabled+forced. Role script ran before and after migration, so grants cover the new table.
5. Connector URLs written into git-ignored `.dev.vars` by `npm run db:connector-urls`; password generated, stored, never printed. All three log in as `stockroom_connector`.
6. Hyperdrive configs (2, caching disabled, origin user `stockroom_connector`): `learn-mcp-step-07` → `step-07`, id `56aa46ae4b464984a96fac243d7a6c10`; `learn-mcp-step-07-enterprise` → `step-07-enterprise`, id `a1d80ae3f08449419a39523e10193a4c`. Both ids in `wrangler.jsonc`; dry-run lists both bindings.
7. Remote D1 migration and deploy at https://learn-mcp-step-07.laiba-imran.workers.dev.

## Verification

Last local run, all in `step-07-multi-tenancy`:

| Check | Command | Result |
|---|---|---|
| Types | `npm run typecheck` | exit 0 |
| Architecture guard | `npm run check:architecture` | passed (9 source files) |
| Tests | `npm test` | 76/76 passing, 12 files |
| Bundle + bindings | `wrangler deploy --dry-run` | bundles; KV, D1, both Hyperdrive bindings resolved |
| RLS matrix, real Postgres (`step-07-dev`) | `npm run verify:rls` | 116/116 passed |
| Real business SQL (`step-07-dev`) | `npm run verify:tools` | 52/52 passed |
| Live anonymous `/mcp` | curl | 401 `missing authorization header` |
| Live OAuth (DCR → sign-up → company choice → consent → token) | scripted curl | 201/200/200/200, 901-char access token |
| Live tools/list | MCP call | 12 tools |
| Live shared-tier read/write | `get_company_settings`, `update_company_settings` | written and read back from shared Neon branch |
| Live enterprise-tier read/write | same tools, tier flipped in D1 | shared row `2/50000`, enterprise row `3/777` |
| Live two-tenant isolation | two users, two companies | each saw only its own settings and company |
| Live membership removal | member row deleted, next call | 403 `A current organization membership is required.` |
| Live Claude connector | manual, signed-in browser | connected via CIMD + OAuth; 12 tools; real calls; `claude.png` |
| Live ChatGPT connector | manual, signed-in browser | custom MCP server added, OAuth through CIMD, real calls; `chatgpt.png` |
| Live `invite_member` | MCP call, deployed Worker | invitation row written, 7-day expiry, inviter = caller |
| Live `remove_member` | MCP call, deployed Worker | member deleted (count 2 → 1), repeat call `MEMBER_NOT_FOUND` |

Tenancy tests: `test/cross-tenant.test.ts` (two companies, separate cache entries, guessed organization id ignored, missing tenant context, tier routing) and `test/permissions.test.ts` (admin vs member vs guest, self-removal). `test/isolation.test.ts` checks tenant context, `org:<orgId>:` key format and per-tier Hyperdrive binding.

`verify:rls` and `verify:tools` ran against `step-07-dev` only; production and enterprise branches covered by migration/role/login checks plus live routing test. Enterprise-tier tool SQL over the enterprise branch's own connection is not script-tested.

## Resolved live defect: member tools from an MCP session

`invite_member` and `remove_member` first returned `INVITE_FAILED` against the deployed Worker. Cause: `betterAuthMemberships()` called `auth.api.createInvitation({ body, headers })` with the MCP request headers, which carry `Authorization: Bearer <OAuth access token>`, not a session cookie. Better Auth validates that server API call against a session, so it answered `401 {"message":"Unauthorized","code":"UNAUTHORIZED"}` and never reached the invitation table. The same call with a browser session cookie succeeded, which isolated the cause.

Fix: tools no longer go through `auth.api.*`. Authorization already resolves caller's `userId`, `organizationId` and `role` from the verified membership row, so `d1Memberships()` writes the row directly, scoped to that verified company:
- `invite` inserts an `invitation` row (`id`, `organizationId`, `email`, `role = 'member'`, `status = 'pending'`, `expiresAt` seven days out, `inviterId` = verified caller) in the same shape Better Auth's organization plugin writes, so the invitee can still accept it through Better Auth. Rejects an email already a member (`ALREADY_A_MEMBER`).
- `remove` deletes `member` where `userId` AND `organizationId` match, so a tool call can never delete a membership in a company the token does not speak for, and answers `MEMBER_NOT_FOUND` when nothing removed.

Verified live after redeploy (version `f21b88a9-95fa-4f20-b763-46d0344468cd`), with a new account through full OAuth flow:
- `invite_member` → success; row in D1 with `status = pending`, inviter = caller, `expiresAt` 7 days out.
- `invite_member` for existing member → clean `ALREADY_A_MEMBER`, no row written.
- `remove_member` for real member → success, `removed: true`; member count 2 → 1.
- `remove_member` again → clean `MEMBER_NOT_FOUND`.
- Claude connector → `invite_member` → "The invitation was recorded" plus id (`claude.png`).

All test users, organizations, invitations and throwaway OAuth client deleted afterwards; D1 holds only the demo account (1 user, 1 organization, 1 member, 0 invitations).

## Demo tenants (controlled test data, not customers)

Both tenants live only in this step's own resources. No customer data seeded.

| Tenant | Sign-in | Company (organization id) | Tier | Settings |
|---|---|---|---|---|
| A | `demo@stockroom.test` | Stockroom Demo's company (`nUmJguJRyP8OENt2WndpcIK6lsL8hi70`) | shared | USD / January / 0 |
| B | `demo-b@stockroom.test` | Demo Company B (`28MjaAjaIRWOcoIchKehOikHkGsyOIqz`) | enterprise | EUR / April / 25000 |

Passwords not recorded here. Each tenant is single admin of its own company, so the two are disjoint by construction.

### Live isolation evidence (deployed Worker, real tokens)

Both tokens obtained through full OAuth flow (DCR → sign-in → company choice → consent → token).

| Check | Result |
|---|---|
| A/B `list_my_companies` | A sees only its company; B sees only `Demo Company B` |
| A/B `update_company_settings` + read back | A: USD/1/0; B: EUR/4/25000 |
| A writes with injected `organizationId` of B | accepted but ignored: A's own row became GBP while B stayed EUR, so extra argument changed nothing |
| A `remove_member` with B's email | `MEMBER_NOT_FOUND`, B's membership intact |
| B `remove_member` with A's email | `MEMBER_NOT_FOUND`, A's membership intact |
| Shared branch `step-07` | exactly one row: A, USD/1/0 |
| Enterprise branch `step-07-enterprise` | exactly one row: B, EUR/4/25000 |
| KV | `org:<A>:settings` and `org:<B>:settings`, two separate keys |
| `/accept-invitation` with no session | 401 "Sign in first" |

Tier comes from `organization.tier` in D1, read per request by `resolveAuthorizationContext`; no tool accepts a tier and no token claim carries one. B set to `enterprise` before its first tool call, so its row landed in the enterprise branch.

### Client limitations

- Company A's client view in `claude.png` and `chatgpt.png` (one company, USD/1/0, `remove_member` for Company B email returning `MEMBER_NOT_FOUND`). Company B's own view captured in `claude-2.png` and `chatgpt-2.png`: one company (`Demo Company B`), settings `EUR / April / 25000`, `remove_member` for `demo@stockroom.test` returning `MEMBER_NOT_FOUND`. Both views obtained by removing connector and re-adding under the other account (Claude's free plan allows one custom connector at a time).
- Claude cached previous `remove_member` schema (asked for `userId` once, got validation error naming `email`, retried correctly). Reconnecting connector refreshes tool list.

## My Involvement and AI Assistance

Implementation (tenant context, company tools, KV caching, tenant routing, invitation handling) written with AI. I created Neon branches, KV namespace, two Hyperdrive configs, applied D1 migrations, and ran RLS matrix and tool verification. During deployment I hit `INVITE_FAILED` on `invite_member`/`remove_member`; AI helped identify that Better Auth's server API calls require a session cookie, not a Bearer token. I applied the fix (direct D1 writes) and verified live. Tested cross-tenant isolation with two demo companies (A and B), confirmed settings/data/member ops stayed scoped, captured screenshots in both Claude and ChatGPT.

## Reflection

- **What I learned:** how tenant context flows from auth token through to RLS, and how KV caching must be scoped per company to avoid cross-tenant leaks.
- **What was difficult:** `INVITE_FAILED` debugging — why Better Auth's server API calls fail with Bearer tokens but work with session cookies.
- **What I want to learn next:** Durable Objects for per-company state and how to migrate schemas across Neon branches without data loss.
