https://learn-mcp-step-13.laiba-imran.workers.dev/mcp

# NOTES.md — Step 13: Durable Jobs with Cloudflare Workflows

## Live Step 13 MCP Endpoint

`https://learn-mcp-step-13.laiba-imran.workers.dev/mcp`

**Status: deployed and verified live.** Version `0290d9cb-ec82-4902-bf76-fec10de2d863`,
deployed 2026-12-06. D1 migrations `0001`–`0003` applied (auth tables), `BETTER_AUTH_SECRET`
is a Worker secret, `/mcp` returns 401 unauthenticated with `WWW-Authenticate`, and the
`GENERATE_SALES_REPORT` Workflow binding is registered. Neon branch `step-13` carries
the `reports` table from `db/migrations/0012_reports.sql` (RLS + grants); the Worker
reaches it via the `learn-mcp-step-13` Hyperdrive config (id `60369d4656cc4afa9c0acf19507bd8cb`,
caching off).

Screenshots: `claude.png`, `claude2.png`, `chatgpt.png`, `chatgpt2.png` — both show a
sales report started, its status, and the final published result.

## What I Built

- `start_sales_report` (write tool): inserts a `reports` row (`status = pending`) for the
  authenticated company, creates a Cloudflare Workflow instance with the tenant envelope
  (`runId`, `orgId`, `userId`, `year`), returns the run ID immediately.
- `get_report_status` (read tool): reads the `reports` row scoped to the company and also
  queries the live Workflow instance, returning the current status plus the finished
  summary (totals, by month, by product, by customer) when complete.
- `approve_report` (admin-only write tool): re-checks membership/role, confirms the
  report is `awaiting_approval`, then sends the `approve-report` event to the Workflow
  instance; the run re-verifies authority at publish time.
- `GenerateSalesReport` (Workflow): `create-report-row` → `compute-summary` (reads a
  year of orders + items, aggregates) → `save-report` (status `awaiting_approval`) →
  `cooldown` sleep → `waitForEvent("approval")` → `publish-report` (status `published`,
  with `approvedBy` merged into the summary). Idempotent row writes; authority re-checked
  before publishing.

## How It Works

- A report is one durable job with ordered steps, a wait for an external event, and a
  status the model can check — the Workflow shape (not a queue of independent messages).
- The tool answers at once with a run ID; heavy aggregation happens in the background
  under `step.do`, so no single request times out.
- Delivery/execution is durable: each `step.do` is retried on failure, and `waitForEvent`
  pauses up to 24 hours for an admin approval without holding a connection.
- Authority at run time: the approver's membership/role is re-checked before publishing;
  a demoted/removed user cannot publish, and the run stays `awaiting_approval`.
- Every run carries the tenant envelope (`orgId`, `userId`, `requestId`) from the
  verified token, and all reads/writes are scoped by `org_id` + row-level security.

## Infrastructure

1. D1 `learn-mcp-step-13-auth` (`d2830a53-…`), APAC, migrations `0001`–`0003` (auth tables).
2. Workflow `GENERATE_SALES_REPORT` → class `GenerateSalesReport` (binding on the Worker).
3. Neon branch `step-13` (from `step-12`), `reports` table with RLS + grants (`0012_reports.sql`).
4. Hyperdrive `learn-mcp-step-13` (`60369d46…`), caching off, bound as `HYPERDRIVE`/`HYPERDRIVE_ENTERPRISE`.
5. KV `learn-mcp-step-13-notes` (`32ebd1fd…`), bound as `SETTINGS`.
6. Worker secret `BETTER_AUTH_SECRET` set on the deployed Worker.

## Verification

| Check | Result |
|---|---|
| `npm run typecheck` | exit 0 (`wrangler types` + `tsc --noEmit`) |
| `npm test` | 16/17 files, 138/139 (single pre-existing `oauth-hardening.test.ts` failure, identical in step-12, environment/DB) |
| `npm run build:widgets` | 2 widgets (sales-chart, order-form) |
| `0012_reports.sql` applied | `reports` table, RLS policy, grants verified |
| Live `/mcp` (anon) | 401 + `WWW-Authenticate` |
| Live auth (sign-up/sign-in) | 200 |
| Live report (Claude) | run `e29e2013-…` → `published`, approvedBy set, totals 607,820 / 124 orders / 1,097 units |
| OAuth metadata | valid |

## Client Testing

- **Deployed (graded)**: `https://learn-mcp-step-13.laiba-imran.workers.dev/mcp`.
- **Claude**: Customize → Connectors → Add custom connector, name `learn-mcp-step-13`,
  URL above.
- **ChatGPT**: Settings → Connectors → add custom MCP server, URL above.
- **Test account**: use your own email + a fresh strong password (shown once, never
  written here).
- **Seed data**: org seeded with 6 customers (`cus-001`..`cus-006`), 8 products, ~120 orders.
  Run `npm run db:seed -- <org-id>` for your own org.
- **Sample prompts**:
  - "Start a sales report for 2025." → returns a run ID.
  - "Get the status of report <runId>." → shows running / awaiting approval + summary.
  - "Approve the report <runId>." (admin) → publishes.
  - Tenant isolation: "Get the status of report <other-org-runId>." → `NOT_FOUND`.
  - Authority at run time: demote the approver before approving → `FORBIDDEN`, stays awaiting approval.

## Resolved Issues

1. Neon branch ledger only recorded up to `0010` (not `0011_imports.sql`) even though the
   `imports` table/policy already existed — registered `0011` in the ledger (checksum
   matched) before running `0012`, so `npm run db:migrate` stayed idempotent.
2. Hyperdrive placeholder IDs in `wrangler.jsonc` replaced with the new config id
   (`60369d46…`) after creation.

## My Involvement and AI Assistance

The Workflow class, the three report tools, the `reports` migration and the tenant-scoped
SQL were written with AI assistance; I didn't write the implementation from scratch.

I personally created the Neon `step-13` branch, the Hyperdrive config (caching off), the
D1 database + auth migrations, set the Worker secret, applied `0012_reports.sql`, and ran
typecheck, tests, and the live client tests in both Claude and ChatGPT.

I debugged the migration-ledger gap (0011 missing on the cloned branch) and verified the
report reached `published` end-to-end, including the approval event and authority re-check.

### Reflection (draft — personalize before tagging)

- **What I learned:** How a Cloudflare Workflow turns a long job into retried, durable
  steps with waits (`step.sleep`, `step.waitForEvent`) and a status the model can poll,
  and why authority must be re-checked at run time (a user may be removed or demoted
  between start and publish). Workflows (ordered, stateful) complement Queues (fan-out,
  independent).
- **What was difficult:** The migration-ledger mismatch on the cloned Neon branch, and
  confirming the approval event actually woke the run and published (status polling vs.
  DB state).
- **What I want to learn next:** MCP Tasks (step 14) built on top of this Workflow, and
  the Events extension (step 15).

## Practice questions

Practice: (fill in your own answers before opening the answers in the README)
