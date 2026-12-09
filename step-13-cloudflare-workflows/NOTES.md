Live MCP URL: https://learn-mcp-step-13.laiba-imran.workers.dev/mcp

# Step 13 notes — Durable Jobs with Cloudflare Workflows

## Status

Deployed and verified live. Version `ae21a430-7bef-40e3-a84d-9c1d5923f031` (redeployed 2026-12-08). D1 migrations `0001`–`0003` applied (auth tables), `BETTER_AUTH_SECRET` is a Worker secret, `/mcp` returns 401 unauthenticated with `WWW-Authenticate`, and `GENERATE_SALES_REPORT` Workflow binding registered. Neon branch `step-13` carries `reports` table from `db/migrations/0012_reports.sql` (RLS + grants); Worker reaches it via `learn-mcp-step-13` Hyperdrive (id `b75b753c43cd49b6bf69eceb87e40e29`, caching off, least-privilege `stockroom_connector` role, `NOBYPASSRLS`).

Redeployed 2026-12-08 to move onto least-privilege Hyperdrive config; only the binding in `wrangler.jsonc` changed, source unchanged (last touched 2026-12-06). Rechecked live (describe_schema returned schema, start_sales_report returned run ID); did not re-capture screenshots. They still represent the same Workflow behaviour.

Screenshots: `claude.png`, `claude2.png`, `chatgpt.png`, `chatgpt2.png` — both show a sales report started and its status. Claude reaches `published` after approval; ChatGPT shots show run still `running` with real preliminary totals, so "published" applies to Claude only.

## What I built

- `start_sales_report` (write tool): inserts a `reports` row (`status = pending`) for the authenticated company, creates a Cloudflare Workflow instance with tenant envelope (`runId`, `orgId`, `userId`, `year`), returns run ID immediately.
- `get_report_status` (read tool): reads the `reports` row scoped to the company and queries the live Workflow instance, returning current status plus finished summary (totals, by month, by product, by customer) when complete.
- `approve_report` (admin-only write tool): re-checks membership/role, confirms report is `awaiting_approval`, then sends `approve-report` event to the Workflow instance; run re-verifies authority at publish time.
- `GenerateSalesReport` (Workflow): `create-report-row` → `compute-summary` (reads a year of orders + items, aggregates) → `save-report` (status `awaiting_approval`) → `cooldown` sleep → `waitForEvent("approval")` → `publish-report` (status `published`, with `approvedBy` merged into summary). Idempotent row writes; authority re-checked before publishing.

## How it works

- A report is one durable job with ordered steps, a wait for an external event, and a status the model can check — the Workflow shape, not a queue of independent messages.
- Tool answers at once with a run ID; heavy aggregation happens in the background under `step.do`, so no single request times out.
- Delivery/execution durable: each `step.do` retried on failure; `waitForEvent` pauses up to 24 hours for admin approval without holding a connection.
- Authority at run time: approver's membership/role re-checked before publishing; a demoted/removed user cannot publish, run stays `awaiting_approval`.
- Every run carries tenant envelope (`orgId`, `userId`, `requestId`) from verified token; all reads/writes scoped by `org_id` + RLS.

## Infrastructure

1. D1 `learn-mcp-step-13-auth` (`d2830a53-…`), APAC, migrations `0001`–`0003` (auth tables).
2. Workflow `GENERATE_SALES_REPORT` → class `GenerateSalesReport` (binding on Worker).
3. Neon branch `step-13` (from `step-12`), `reports` table with RLS + grants (`0012_reports.sql`).
4. Hyperdrive `learn-mcp-step-13` (`b75b753c…`), caching off, bound as `HYPERDRIVE`/`HYPERDRIVE_ENTERPRISE`.
5. KV `learn-mcp-step-13-notes` (`32ebd1fd…`), bound as `SETTINGS`.
6. Worker secret `BETTER_AUTH_SECRET` set on deployed Worker.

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

## Client testing

- Deployed (graded): `https://learn-mcp-step-13.laiba-imran.workers.dev/mcp`.
- Claude: Customize → Connectors → Add custom connector, name `learn-mcp-step-13`, URL above.
- ChatGPT: Settings → Connectors → add custom MCP server, URL above.
- Test account: own email + fresh strong password (shown once, never written here).
- Seed data: org seeded with 6 customers (`cus-001`..`cus-006`), 8 products, ~120 orders. Run `npm run db:seed -- <org-id>` for own org.
- Sample prompts: "Start a sales report for 2025." → returns run ID. "Get the status of report <runId>." → shows running/awaiting approval + summary. "Approve the report <runId>." (admin) → publishes. Tenant isolation: "Get the status of report <other-org-runId>." → `NOT_FOUND`. Authority at run time: demote approver before approving → `FORBIDDEN`, stays awaiting approval.

## Resolved issues

1. Neon branch ledger only recorded up to `0010` (not `0011_imports.sql`) even though `imports` table/policy already existed — registered `0011` in ledger (checksum matched) before running `0012`, so `npm run db:migrate` stayed idempotent.
2. Hyperdrive placeholder IDs in `wrangler.jsonc` replaced with new config id (`b75b753c…`) after creation.

## My involvement and AI assistance

Workflow class, three report tools, `reports` migration and tenant-scoped SQL written with AI . I created Neon `step-13` branch, Hyperdrive config (caching off), D1 database + auth migrations, set Worker secret, applied `0012_reports.sql`, ran typecheck, tests, live client tests in both Claude and ChatGPT. Debugged migration-ledger gap (0011 missing on cloned branch) and verified report reached `published` end-to-end, including approval event and authority re-check.

## Reflection

- **What I learned:** how a Cloudflare Workflow turns a long job into retried, durable steps with waits (`step.sleep`, `step.waitForEvent`) and a status the model can poll, and why authority must be re-checked at run time (a user may be removed or demoted between start and publish). Workflows (ordered, stateful) complement Queues (fan-out, independent).
- **What was difficult:** migration-ledger mismatch on cloned Neon branch, and confirming the approval event actually woke the run and published (status polling vs DB state).
- **What I want to learn next:** MCP Tasks (step 14) built on top of this Workflow, and Events extension (step 15).
