https://learn-mcp-step-07.laiba-imran.workers.dev/mcp

# NOTES.md — Step 07 Multi-Tenant MCP Server

## Live Step 07 MCP Endpoint

The Step 07 MCP server is configured to answer at:
`https://learn-mcp-step-07.laiba-imran.workers.dev/mcp`

**Status: deployed and verified live.** Version `09c93906-0f68-45a5-838d-d7e57ee39ea7`,
deployed 2026-12-04 (email-based `remove_member`, Better Auth adapter writes, and the
`/accept-invitation` page). The remote D1 migrations `0001_better_auth.sql` and
`0002_organization_tier.sql` are applied to `learn-mcp-step-07-auth` (17 tables,
`organization.tier` = `TEXT NOT NULL DEFAULT 'shared'`), `BETTER_AUTH_SECRET` is a
Worker secret, and the endpoint answers `/mcp` with 401 unauthenticated and with
the 12 tools when authorized.

The Neon side is finished too: all three branches carry the seven migrations with
`company_settings` under forced row-level security, each has the
`stockroom_connector` role, and both Hyperdrive configs exist with query caching
disabled and are bound in `wrangler.jsonc`.

Client testing: both screenshots are captured, and both show a cross-company
refusal as well as real data.

- `claude.png` — Claude, connected as the demo user of **Company A**, called
  `list_my_companies` (one company), `get_company_settings` (USD/1/0) and
  `remove_member` with `demo-b@stockroom.test`, a member of **Company B**. The tool
  answered `MEMBER_NOT_FOUND`: the email is resolved only inside the verified
  company. Nothing was removed.
- `chatgpt.png` — ChatGPT's custom MCP server did the same three calls with the
  same result, then `list_company_members` showed only the single Company A
  member.

Both clients are signed in as Company A: Company B's view needs its own sign-in
(see **Client limitations** below). Claude's free plan allows exactly one custom
connector, so adding Step 07 replaced the Step 06 connector
(`learn-mcp-step-06.laiba-imran.workers.dev/mcp`).

## Architecture Overview

### Shared vs Enterprise Tenants

**Shared tier (default):** All standard companies share one PostgreSQL database with Row-Level Security (RLS). Every request sets `app.tenant_id` transaction-local via `set_config('app.tenant_id', $org_id, true)`. PostgreSQL RLS policies then automatically filter rows so each company only sees its own data. The connector role `stockroom_connector` has `NOBYPASSRLS` — it cannot skip the security filter.

**Enterprise tier:** Enterprise customers get their own Neon branch (`step-07-enterprise`) with a dedicated database. Same tool interface, no cross-tenant access. Query caching is disabled on the enterprise Hyperdrive config so cached answers can't leak between companies.

### How Tenant Context Flows

1. OAuth sign-in → Better Auth sets session + active organization
2. User selects which company to use (organization selection page)
3. `resolveTenant()` reads the verified token: `orgId`, `userId`, `role`, `tier`
4. `forTenant(database, orgId, work)` sets `app.tenant_id` per-transaction
5. Every tool query implicitly filters by `org_id` via RLS
6. Results carry `org_id` so KV keys can be scoped

### Database Routing

- **Shared tier:** Shared Hyperdrive → shared Neon DB → RLS per transaction
- **Enterprise tier:** Enterprise Hyperdrive → enterprise Neon branch → dedicated DB
- Tools don't know which tier they use; the router decides based on the tenant's `tier` column

### KV Caching

- Settings are cached in Workers KV under `org:<orgId>:settings`, with a 300 second TTL.
- Read path: KV first; on a miss the tool reads Neon inside the tenant transaction and refills the cache.
- Write path: Neon first (inside the tenant transaction), then the same company's key is overwritten. No other company's key is touched.
- KV is only a cache. If it is stale or empty, the answer still comes from Neon behind row-level security, so a stale cache can never cross the tenant boundary.

### Security Model

- RLS requires `app.tenant_id` to be set per-transaction
- Connector role has `NOBYPASSRLS` — cannot bypass row-level security
- KV eventually consistent — always write-through to Neon first
- Model-supplied `org_id` or `user_id` cannot be trusted — must come from verified token
- If a user's token is compromised, the attacker can access any company the user is a member of — no additional transport security
- Cross-tenant tests prove isolation; any leak fails the suite immediately

### Migrations

Two separate migration sets, which is easy to mix up:

**Neon** (`db/migrations/`, run by `npm run db:migrate`):

- 0001–0006 come from Step 06 unchanged; the ledger table keeps its old name, `public.step06_schema_migrations`, because the `step-07` branch is cloned from `step-06` and already has those six recorded under it.
- `0007_company_settings.sql` is the new one: `public.company_settings`, keyed by `organization_id`, with `ENABLE`/`FORCE ROW LEVEL SECURITY` and the same `tenant_isolation` policy as the sales tables, plus connector grants.
- Run it on `step-07-dev` first, then on `step-07` and `step-07-enterprise` with `--production` / `--enterprise`. The enterprise branch inherits the ledger from its parent, so no migration is applied twice.

**D1** (`migrations/`, Better Auth tables, run by `wrangler d1 migrations apply`):

- `0001_better_auth.sql` creates the auth, organization and OAuth tables.
- `0002_organization_tier.sql` adds `organization.tier` (`'shared'` by default). This is where the verified tenant tier is read from on every request.

### Invitation Acceptance

- A signed-in user whose verified email matches the invitation email can accept and join the company
- The server does not send emails — the user must have received the invitation out-of-band
- On acceptance, Better Auth's `addMember` is called within the tenant context, and the user's session is updated to the selected organization
- If emails don't match, the invitation is rejected

## What I Implemented

### Tenant Context Module (`src/tenant.ts`)

- `resolveTenant(ctx)` — resolves `{ orgId, userId, role, tier }` from verified auth token
- `tenantKey(ctx, ...parts)` — generates `org:<orgId>:...` KV key
- `tenantObjectName(ctx)` — generates `org:<orgId>:user:<userId>` Durable Object name
- `forTenant(database, organizationId, work)` — transaction with `set_config('app.tenant_id', $1, true)`
- `TenantContextMissingError` — thrown when no company context is available
- `TenantEnvelope` — carries `orgId`, `userId`, `requestId` with background messages

### Company Tools (in `src/business-tools.ts`)

- `list_my_companies` — lists the companies the signed-in user belongs to (`member` joined to `organization`), keyed on the verified user id
- `get_company_settings` — currency, fiscal year start and sales threshold; KV first, Neon on a miss
- `update_company_settings` — admin-only; reads the current row, upserts only the fields that were sent, then refreshes this company's cache entry
- `invite_member` — admin-only; writes a pending `invitation` row for the company the token already speaks for (no organization argument exists), expires in 7 days, inviter is the verified caller
- `remove_member` — admin-only; deletes the `member` row inside the verified company, and an admin cannot remove themselves

Role checks read `role` from the verified membership row resolved during authorization. The tools take no organization id, so there is nothing for the model to spoof; a call with no verified company returns `TENANT_CONTEXT_MISSING`.

### Security Features

- Admin verification on `update_company_settings`, `invite_member`, `remove_member`
- Only users with `role = 'admin'` can perform administrative operations
- RLS ensures cross-tenant data isolation at the PostgreSQL level
- Tenant context must come from verified authentication, never from tool arguments

## Infrastructure

Done so far (free tier):

1. **D1** `learn-mcp-step-07-auth` (`06edbd59-fff8-41a8-9d30-b28e69994245`) — created earlier, not recreated.
2. **KV namespace** `step07-settings`, id `13b4c82664254e0cbfc079dbf083bcf8`, bound as `SETTINGS`. It is a new namespace; the only other one in the account is Step 04's `NOTES`, which Step 07 must not touch because its keys belong to another step.

3. **Neon branches** (3, inside the free 10-branch limit), all cloned from the
existing project's `step-06` branch:
   - `step-07` — shared production
   - `step-07-dev` — development and tests
   - `step-07-enterprise` — enterprise tenants

   All three report the six inherited migrations in
   `public.step06_schema_migrations`, which is how the clones were confirmed.

Done on all three branches (`step-07-dev`, then `step-07` and
`step-07-enterprise` with `--production` / `--enterprise`):

4. **Connector role** `stockroom_connector` (LOGIN, `NOBYPASSRLS`, no CREATE, no
   TRUNCATE, migration ledger hidden) and migration `0007_company_settings.sql`
   applied on top of the six inherited ones. Each branch reports 7 migrations
   and `company_settings` with `relrowsecurity` and `relforcerowsecurity` true.
   The role script ran before and after the migration, so its grants also cover
   the new table.
5. **Connector URLs** written into the git-ignored `.dev.vars` by
   `npm run db:connector-urls`; the password was generated, stored there and
   never printed. All three log in as `stockroom_connector`, not the owner.
6. **Hyperdrive configs** (2, query caching **disabled**, origin user
   `stockroom_connector`):
   - `learn-mcp-step-07` → `step-07`, id `56aa46ae4b464984a96fac243d7a6c10`
   - `learn-mcp-step-07-enterprise` → `step-07-enterprise`, id
     `a1d80ae3f08449419a39523e10193a4c`

   Both ids are in `wrangler.jsonc` (no `0000…` placeholder left), and
   `wrangler deploy --dry-run` lists both bindings with those ids.

Done: the remote D1 migration (`0001_better_auth.sql`, `0002_organization_tier.sql`,
17 tables) and the deploy, at `https://learn-mcp-step-07.laiba-imran.workers.dev`.

The Hyperdrive ids above replaced the `0000…` placeholders in `wrangler.jsonc` as
soon as the configs existed; an invented id would have pointed at another step's
database.

## Verification

Last local run, all in `step-07-multi-tenancy`:

| Check | Command | Result |
|---|---|---|
| Types | `npm run typecheck` | exit 0 |
| Architecture guard | `npm run check:architecture` | passed (9 source files) |
| Tests | `npm test` | 76/76 passing in 12 files |
| Bundle + bindings | `wrangler deploy --dry-run` | bundles; KV, D1, both Hyperdrive bindings resolved |
| RLS matrix, real Postgres (`step-07-dev`) | `npm run verify:rls` | 116/116 checks passed |
| Real business SQL (`step-07-dev`) | `npm run verify:tools` | 52/52 checks passed |
| Live anonymous `/mcp` | `curl` | 401 `missing authorization header` |
| Live OAuth (DCR → sign-up → company choice → consent → token) | scripted `curl` | 201 / 200 / 200 / 200, 901-char access token |
| Live tools/list | MCP call | 12 tools |
| Live shared-tier read/write | `get_company_settings`, `update_company_settings` | written and read back from the shared Neon branch |
| Live enterprise-tier read/write | same tools, tier flipped in D1 | shared row stayed `2/50000`, enterprise row `3/777` |
| Live two-tenant isolation | two users, two companies | each saw only its own settings and its own company |
| Live membership removal | member row deleted, next call | 403 `A current organization membership is required.` |
| Live Claude connector | manual, signed-in browser | connected via CIMD + OAuth; 12 tools; real tool calls; `claude.png` |
| Live ChatGPT connector | manual, signed-in browser | custom MCP server added, OAuth through CIMD, real tool calls; `chatgpt.png` |
| Live `invite_member` | MCP call, deployed Worker | invitation row written, 7-day expiry, inviter = caller |
| Live `remove_member` | MCP call, deployed Worker | member deleted (count 2 → 1), repeat call `MEMBER_NOT_FOUND` |

The tests that matter for tenancy are `test/cross-tenant.test.ts` (two companies,
separate cache entries, guessed organization id ignored, missing tenant context,
tier routing) and `test/permissions.test.ts` (admin vs member vs guest, self-removal).
`test/isolation.test.ts` checks the tenant context, the `org:<orgId>:` key format
and that each tier reads its own Hyperdrive binding.

`verify:rls` and `verify:tools` both ran against the real `step-07-dev` branch
(the scripts deliberately target the dev branch only, so the production and
enterprise branches are held by their own migration and role checks above):
the first is the full two-company matrix (read, update, delete, insert and the
`company_settings` policy) as the connector role, the second runs the tool SQL
(keyset pagination, filters, summaries, `create_order`, duplicate and
zero-quantity rejection) and rolls every change back.

Enterprise-tier tool calls against real Postgres are still covered only by the
migration, role and login checks plus the live routing test (shared row `2/50000`
vs enterprise row `3/777`); no script runs the tool SQL over the enterprise
branch's own connection.

## Resolved live defect: member tools from an MCP session

`invite_member` and `remove_member` first returned `INVITE_FAILED` against the
deployed Worker. Cause: `betterAuthMemberships()` called
`auth.api.createInvitation({ body, headers })` with the MCP request headers,
which carry `Authorization: Bearer <OAuth access token>`, not a session cookie.
Better Auth validates that server API call against a **session**, so it answered
`401 {"message":"Unauthorized","code":"UNAUTHORIZED"}` and never reached the
invitation table. The identical call with a browser session cookie succeeded,
which is how the cause was isolated.

Fix: the tools no longer go through `auth.api.*`. Authorization already resolves
the caller's `userId`, `organizationId` and `role` from the verified membership
row, so `d1Memberships()` writes the row directly, scoped to that verified
company:

- `invite` inserts an `invitation` row (`id`, `organizationId`, `email`,
  `role = 'member'`, `status = 'pending'`, `expiresAt` seven days out,
  `inviterId` = the verified caller) in the same shape Better Auth's own
  organization plugin writes, so the invitee can still accept it through Better
  Auth. It rejects an email that is already a member (`ALREADY_A_MEMBER`).
- `remove` deletes `member` where `userId` **and** `organizationId` match, so a
  tool call can never delete a membership in a company the token does not speak
  for, and answers `MEMBER_NOT_FOUND` when nothing was removed.

Verified live after redeploy (version `f21b88a9-95fa-4f20-b763-46d0344468cd`),
with a new account through the full OAuth flow:

| Call | Result |
|---|---|
| `invite_member` | success; row in D1 with `status = pending`, inviter = caller, `expiresAt` 7 days out |
| `invite_member` for an existing member | clean `ALREADY_A_MEMBER`, no row written |
| `remove_member` for a real member | success, `removed: true`; member count 2 → 1 |
| `remove_member` again | clean `MEMBER_NOT_FOUND` |
| Claude connector → `invite_member` | "The invitation was recorded" plus the id (`claude.png`) |

All test users, organizations, invitations and the throwaway OAuth client were
deleted afterwards; D1 holds only the demo account (1 user, 1 organization,
1 member, 0 invitations).

## Demo tenants (controlled test data, not customers)

Both tenants live only in this step's own resources. No customer data was seeded.

| Tenant | Sign-in | Company (organization id) | Tier | Settings |
|---|---|---|---|---|
| A | `demo@stockroom.test` | Stockroom Demo's company (`nUmJguJRyP8OENt2WndpcIK6lsL8hi70`) | shared | USD / January / 0 |
| B | `demo-b@stockroom.test` | Demo Company B (`28MjaAjaIRWOcoIchKehOikHkGsyOIqz`) | enterprise | EUR / April / 25000 |

Passwords are not recorded here. Each tenant is the single admin of its own
company, so the two are disjoint by construction.

### Live isolation evidence (deployed Worker, real tokens)

Both tokens were obtained through the full OAuth flow (DCR → sign-in → company
choice → consent → token).

| Check | Result |
|---|---|
| A / B `list_my_companies` | A sees only its company; B sees only `Demo Company B` |
| A / B `update_company_settings` + read back | A: USD/1/0; B: EUR/4/25000 |
| A writes with an injected `organizationId` of B | accepted but ignored: A's own row became GBP while B stayed EUR, so the extra argument changed nothing |
| A `remove_member` with B's email | `MEMBER_NOT_FOUND`, B's membership intact |
| B `remove_member` with A's email | `MEMBER_NOT_FOUND`, A's membership intact |
| Shared branch `step-07` | exactly one row: A, USD/1/0 |
| Enterprise branch `step-07-enterprise` | exactly one row: B, EUR/4/25000 |
| KV | `org:<A>:settings` and `org:<B>:settings`, two separate keys |
| `/accept-invitation` with no session | 401 "Sign in first" |

The tier comes from `organization.tier` in D1, read per request by
`resolveAuthorizationContext`; no tool accepts a tier and no token claim carries
one. B was set to `enterprise` before its first tool call, which is how its row
landed in the enterprise branch instead of the shared one.

### Client limitations

- Company A's client view is in `claude.png` and `chatgpt.png` (one company,
  USD/1/0, and `remove_member` for a Company B email returning `MEMBER_NOT_FOUND`).
  Company B's own client view is now captured too, in `claude-2.png` and
  `chatgpt-2.png`: one company (`Demo Company B`), settings `EUR / April /
  25000`, and `remove_member` for `demo@stockroom.test` returning
  `MEMBER_NOT_FOUND`. Both views were obtained by removing the connector and
  re-adding it under the other account (Claude's free plan allows one custom
  connector at a time).
- Claude cached the previous `remove_member` schema (it asked for `userId` once,
  got a validation error that named `email`, and retried correctly). Reconnecting
  the connector refreshes the tool list.

## My Involvement and AI Assistance

The implementation code for tenant context, company tools, KV caching, tenant routing, and invitation handling was written with AI assistance. I did not write the implementation from scratch.

I personally created the Neon branches (`step-07`, `step-07-dev`, `step-07-enterprise`), created the KV namespace, created the two Hyperdrive configurations, applied D1 migrations, and ran the RLS matrix and tool verification scripts myself.

During deployment, I encountered the `INVITE_FAILED` error when testing `invite_member` and `remove_member` through the deployed Worker. I shared the error with AI, which helped me identify that Better Auth's `auth.api.*` calls require a session cookie, not a Bearer token. I then applied the fix (direct D1 writes instead of `auth.api.*`) and verified it live.

I also tested cross-tenant isolation by creating two demo companies (A and B), signing in as each, and confirming that settings, data, and member operations stayed scoped to the correct company. I captured screenshots in both Claude and ChatGPT.

### Reflection

- **What I learned:** How tenant context flows from auth token through to RLS, and how KV caching must be scoped per company to avoid cross-tenant leaks.
- **What was difficult:** The `INVITE_FAILED` debugging — understanding why Better Auth's server API calls fail with Bearer tokens but work with session cookies.
- **What I want to learn next:** I want to understand Durable Objects for per-company state and how to migrate schemas across Neon branches without data loss.