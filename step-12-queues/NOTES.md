https://learn-mcp-step-12.laiba-imran.workers.dev/mcp

# NOTES.md — Step 12: Background Work with Queues

## Live Step 12 MCP Endpoint

`https://learn-mcp-step-12.laiba-imran.workers.dev/mcp`

**Status: deployed and verified live.** Version `dea63182-349a-464b-9fba-02e13db85ef6`,
deployed 2026-12-06. D1 migrations `0001`–`0003` applied (19 tables), `BETTER_AUTH_SECRET`
is a Worker secret, `/mcp` returns 401 unauthenticated with `WWW-Authenticate`, and
the queue triggers are registered for `learn-mcp-step-12-order-imports` plus its DLQ.
Neon branch `step-12` carries the `imports`/`import_rows` tables from
`db/migrations/0011_imports.sql` (RLS + grants); the Worker reaches it via the
`learn-mcp-step-12` Hyperdrive config (caching off).

Screenshots: `claude.png`, `claude2.png`, `chatgpt.png`, `chatgpt2.png` — both show a
bulk import started and its status (including failed rows). Claude Free allows one
custom connector, so Step 12 replaced the Step 11 connector.

## What I Built

- `bulk_import_orders` (write tool): validates CSV header
  (`customer_id,order_date,product_id,quantity`) and 100k-char limit, records an
  `imports` row + one `import_rows` row per data row in Neon, splits rows into
  batches of 50, sends each batch to the queue, returns import ID immediately.
- `get_import_status` (read tool): reads `imports`/`import_rows` for the
  authenticated company only — status, rows done/failed, refused reason, failed rows.
- `handleImportQueue` (consumer): sets `app.tenant_id` per transaction, verifies
  the import belongs to the company, re-checks membership/role in D1 before
  writing, validates each row (date, quantity, customer, product), inserts orders
  and items idempotently (`imp-<importId>-r<rowNumber>`).
- `handleImportDlq` (DLQ consumer): marks exhausted rows failed with
  "Exhausted retries (dead-letter queue)." so an import still finishes.

## How It Works

- A tool call must answer in seconds, so big imports go to a queue: the tool
  answers at once with an import ID; the Worker consumes batches in the background.
- Delivery is at least once → every write is idempotent (import ID + row number).
- Transient errors (lost DB connection) retry the message; validation errors
  (bad date, missing customer) mark the row failed without retry.
- Every message carries the tenant envelope (`orgId`, `userId`, `requestId`) from
  the verified token, never from the CSV; the consumer re-checks membership before
  writing. Removed mid-import → import marked `refused`, remaining rows failed.

## Infrastructure

1. D1 `learn-mcp-step-12-auth` (`c494ca2c-…`), APAC, migrations `0001`–`0003` (19 tables).
2. Queues `learn-mcp-step-12-order-imports` (`df24a911…`) + DLQ `…-dlq` (`5fbc3a09…`).
3. Neon branch `step-12` (from `step-11`), `imports`/`import_rows` with RLS + grants.
4. Hyperdrive `learn-mcp-step-12` (`84917484…`), caching off, bound as `HYPERDRIVE`.
5. KV `learn-mcp-step-12-notes` (`c50ef6ab…`), bound as `SETTINGS`.
6. Worker secret `BETTER_AUTH_SECRET` set on the deployed Worker.

## Verification

| Check | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm test` | 17 files, 139 tests passing |
| `npm run verify:tools` | 54/54 |
| `npm run verify:rls` | 116/116 |
| `npm run build:widgets` | 3 widgets |
| `0011_imports.sql` applied | tables, index, RLS, grants verified |
| Live `/mcp` (anon) | 401 + `WWW-Authenticate` |
| Live auth (sign-up/sign-in) | 200, token returned |
| Live import (Claude) | 2/2 done, 0 failed |
| OAuth metadata | valid JSON |

## Client Testing

- **Local**: `npx wrangler dev --port 8790` from `step-12-queues`; MCP at
  `http://127.0.0.1:8790/mcp`, sign-in at `http://127.0.0.1:8790/sign-in`.
  Tunnel: `C:/tools/cloudflared.exe tunnel --url http://localhost:8790`
  → `https://territory-americans-pad-tested.trycloudflare.com/mcp`.
- **Deployed (graded)**: `https://learn-mcp-step-12.laiba-imran.workers.dev/mcp`.
- **Claude (Free)**: Customize → Connectors → Add custom connector, name
  `learn-mcp-step-12`, URL above; only one connector at a time on Free.
- **ChatGPT**: Settings → Connectors → add custom MCP server, URL above; uses DCR
  (CIMD removed).
- **Test account**: use your own email + a fresh strong password (shown once, never
  written here). Don't reuse the Step 11 password.
- **Seed data**: org `7lEZvAsX18XepQTAZNaMIzWIh9blqvQP` seeded with 6 customers
  (`cus-001`..`cus-006`), 8 products (`prod-rice`, `prod-oil`, …), 120 orders.
  Run `npm run db:seed -- <org-id>` for your own org.
- **Sample CSV**:
  ```
  customer_id,order_date,product_id,quantity
  cus-001,2025-01-15,prod-rice,2
  cus-002,2025-01-16,prod-oil,5
  ```
  Prompts: "Import these orders using the CSV below." then
  "Check the status of import [ID]." / "Are there any failed rows?"
  Tenant isolation: "List orders for my company."

## Resolved Issues

1. `QUERY_FAILED` on `list_orders` (Hyperdrive connection drop) → restarted dev server.
   Same fix for `IMPORT_CREATE_FAILED` in ChatGPT.
2. `checkMembership` queried Neon's `member` table (doesn't exist there) → switched to
   D1 (`env.DB`).
3. ChatGPT "Metadata document fetch returned HTTP 403" from CIMD → removed CIMD;
   DCR fallback enabled.
4. Tunnel HTTPS→HTTP origin mismatch → added `trustedOrigins` (tunnel + localhost);
   added `/sign-up` route + form (Better Auth only ships sign-in UI).
5. "Disallowed operation" on first run (Better Auth `resources` at global scope) →
   cleaned `.wrangler/state`, re-ran migrations.

## Client Limitations

- Claude Free: one custom connector at a time.
- ChatGPT custom MCP support depends on plan/workspace policy.
- Tunnel URL dies with the process; use the deployed URL for anything persistent.
- Hyperdrive drops recur after long dev-server runtime; restart when it happens.

## My Involvement and AI Assistance

The queue producer, consumer, DLQ handler, idempotent writes and status tool were
written with AI assistance; I didn't write the implementation from scratch.

I personally created both queues + DLQ, the D1 database + migrations, the Hyperdrive
config, cloned the Neon `step-12` branch + applied its migration, set the Worker
secret, and ran typecheck, tests, `verify:tools`, `verify:rls`.

I debugged `QUERY_FAILED`/`IMPORT_CREATE_FAILED` (Hyperdrive drop +
`checkMembership` hitting Neon) and the ChatGPT CIMD 403 with AI's help, applied
the fixes, and verified them live. I seeded my org, ran the import in both
clients, and captured the screenshots.

### Reflection (draft — personalize before tagging)

- **What I learned:** How a queue turns a slow, timeout-prone tool call into many
  small background messages with retries and a DLQ, and why every consumer write
  must be idempotent (at-least-once delivery). Background work must carry and
  re-check the tenant envelope instead of trusting file data.
- **What was difficult:** Tracing Hyperdrive drops and the `checkMembership`
  database mismatch, and getting ChatGPT to connect (CIMD 403 + tunnel origin
  mismatch).
- **What I want to learn next:** Cloudflare Workflows (step 13) for ordered jobs
  with waits, and MCP Tasks (step 14) on top of them.

## Practice questions

Practice: (fill in your own answers before opening the answers in the README)

