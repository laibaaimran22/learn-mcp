Live MCP URL: https://learn-mcp-step-14.laiba-imran.workers.dev/mcp

# Step 14 notes — Long-Running Work with Tasks

## Status

Deployed and verified live. Version `8b0b47c1-3c3f-4ead-879b-0ffa4111ec2a`, deployed 2026-12-06. D1 migrations `0001`–`0003` applied (auth tables), `BETTER_AUTH_SECRET` is a Worker secret, `/mcp` returns 401 unauthenticated with `WWW-Authenticate`, and `GENERATE_SALES_REPORT` Workflow binding registered. Neon branch `step-13` carries `reports` table from `db/migrations/0012_reports.sql` (RLS + grants); Worker reaches it via reused `learn-mcp-step-13` Hyperdrive (id `60369d4656cc4afa9c0acf19507bd8cb`, caching off). KV `learn-mcp-step-14-notes` holds per-user notes.

Screenshots: `claude.png`, `claude2.png`, `chatgpt.png`, `chatgpt2.png` — both show a sales report started (2025, 124 orders) and its status, including the `input_required` confirmation prompt.

## What I built

- `generate_sales_report` (task tool): creates a Cloudflare Workflow instance for the authenticated company and returns a task handle (the instance ID) immediately; client tracks it with `tasks/get`.
- Task handlers `tasks/get`, `tasks/update`, `tasks/cancel`, `tasks/list` plus capability registration in `src/index.ts`. Task state derived from Workflow instance + `reports` table (durable, tenant-scoped) — no in-memory state.
- Large reports (>100 orders) pause at `input_required` with "Large report: N orders. Confirm to continue.", and the Workflow waits on `step.waitForEvent("confirm-report")`; client answers through `tasks/update`.
- Cancellation: `tasks/cancel` terminates the underlying Workflow run (not just the task row).
- `TaskStatus` widget (`widgets/task-status.html`, `widgets-src/task-status.tsx`) shows progress and then the finished report.
- Ownership: every `tasks/get`/`tasks/cancel` verifies the task belongs to the caller's company; a foreign task ID returns the same answer as a missing one (no existence leak).
- Step 13 tools (`start_sales_report`, `get_report_status`, `approve_report`) remain as fallback for clients without Tasks support.

## How it works

- A task handle is the Workflow instance ID, so any copy of the stateless Worker can answer `tasks/get` — state lives in the instance + `reports` table, not in memory.
- Task lifecycle maps from the Workflow: `working` → `input_required` → `completed`/`failed`/`cancelled`.
- Authority at run time: membership/role re-checked before publishing; a user removed while the task waits in `input_required` has the task cancelled with a clear reason instead of continuing.
- Heavy aggregation runs under `step.do`, so no single request times out; `waitForEvent` pauses up to 24 hours for confirmation without holding a connection.

## Infrastructure

1. D1 `learn-mcp-step-14-auth` (`0601d1e6-d46a-46b4-9f73-a1710b7a72fc`), APAC, migrations `0001`–`0003` (auth tables).
2. Workflow `GENERATE_SALES_REPORT` → class `GenerateSalesReport`, binding on Worker (name `generate-sales-report-step14`).
3. Neon branch `step-13` (reused from step 13, no new branch), `reports` table with RLS + grants (`0012_reports.sql`).
4. Hyperdrive `learn-mcp-step-13` (`60369d4656cc4afa9c0acf19507bd8cb`), caching off, bound as `HYPERDRIVE`/`HYPERDRIVE_ENTERPRISE`.
5. KV `learn-mcp-step-14-notes` (`4a6d9d714e8949668147a8f6392cfc13`), bound as `SETTINGS`.
6. Worker secret `BETTER_AUTH_SECRET` set on deployed Worker.
7. CIMD plugin enabled with global `fetch`.

## Verification

| Check | Result |
|---|---|
| `npm run typecheck` | exit 0 (`wrangler types` + `tsc --noEmit`) |
| `npm test` | 18 files, 146/146 (incl. `tasks.test.ts` 7 tests: cross-tenant + cancellation) |
| `npm run verify:tools` | 54/54 |
| `npm run verify:rls` | 116/116 |
| `npm run build:widgets` | 4 widgets (sales-chart, order-form, orders-table, task-status) |
| `0012_reports.sql` (reused) | `reports` table, RLS policy, grants verified |
| Live `/mcp` (anon) | 401 + `WWW-Authenticate` |
| Live auth (sign-up/sign-in) | 200 |
| Live report (Claude) | 2025 → `running` + `input_required` (124 orders); 2024/2023 → `working` |
| OAuth metadata | valid |
| CIMD metadata fetch | fixed (global fetch) |

## Client testing

- Deployed (graded): `https://learn-mcp-step-14.laiba-imran.workers.dev/mcp`.
- Claude: Customize → Connectors → Add custom connector, name `learn-mcp-step-14`, URL above.
- ChatGPT: Settings → Connectors → add custom MCP server, URL above.
- Test account: own email + fresh strong password (shown once, never written here).
- Seed data: org seeded with 6 customers (`cus-001`..`cus-006`), 8 products, ~120 orders. Run `npm run db:seed -- <org-id>` for own org.
- Sample prompts: "Start a sales report for 2025." → returns task handle (2025 has 124 orders, pauses at `input_required`: "Large report: 124 orders. Confirm to continue." with partial summary: 124 orders, 1,097 units, 607,820 revenue; top product prod-coffee 153,750; top customer cus-002 122,950 / 22 orders). "Get the status of report <taskId>." → shows running/working/input_required. "Approve the report <runId>." (admin) → publishes (step 13 fallback). Tenant isolation: "Get the status of report <other-org-taskId>." → `NOT_FOUND`. Cancellation: cancel the task → Workflow run terminated.

### Claude support findings (from claude.png / claude2.png)

- Claude connected after CIMD fix and created report tasks:
  - 2025 → task `234343b9-d17c-4879-877e-23e3eadee23b`, status `running`, `input_required` "Large report: 124 orders. Confirm to continue.", partial summary (124 orders / 1,097 units / 607,820 revenue; top product prod-coffee 153,750; top customer cus-002 122,950 / 22 orders). Claude did not expose `tasks/get` or `tasks/cancel`, fell back to `get_report_status`.
  - 2024 → task `2c8ee85a-52d7-4b20-a1f5-842aaad21bfe`, status `working` ("Report started.").
  - 2023 → task `241b2cb6-1225-4e12-88e0-c0533a11c374`, status `working`.
- Claude does not yet surface the Tasks extension handlers; step 13 fallback tools carried the whole flow.

### ChatGPT support findings (from chatgpt.png / chatgpt2.png)

- ChatGPT connected and created report tasks:
  - 2025 → task `ed5e3638-c559-4a95-9afc-03baa7ce986e`, status `running`.
  - 2024 → task `0a804809-bed5-4107-808d-9deb135ec64f`, status `running`.
  - 2023 → task `c66927f4-3f63-4384-b164-79fe5ef42b2f`, "Running – not cancelled" (tasks/cancel unavailable).
- 2025 summary returned: 124 orders / 1,097 units / 607,820 revenue; product table Coffee 153,750, Beans 101,520, Oil 94,720, Flour 77,280.
- ChatGPT's `approve_report` call returned `INVALID_STATE` (report not in `awaiting_approval` at that point).
- ChatGPT does not yet expose `tasks/get`/`tasks/cancel`; step 13 fallback tools were used, same caveat as Claude.

## Resolved issues

1. Claude connection initially failed with `{"error":"invalid_client","error_description":"Failed to fetch metadata document (network error or redirect blocked)"}`. Fixed by enabling CIMD plugin with global `fetch` (redeployed); user retried successfully and screenshots show a working connection. This also cleared the pre-existing `oauth-hardening` test failure.
2. Tasks handlers registered and verified (`verify:tools` 54/54), but neither Claude nor ChatGPT currently surfaces `tasks/get`/`tasks/cancel`/`tasks/list` — both clients fell back to `start_sales_report`/`get_report_status`/`approve_report`. Recorded per submission checklist's client-support exception.
3. Reused step-13 Neon branch and Hyperdrive config (no new branch, no migration, no connection string) as required; only new KV and D1 created.

## My involvement and AI assistance

code was written by AI. I applied migrations `0001`–`0003`, set Worker secret, ran typecheck, tests, `verify:tools`, `verify:rls`, deployed, ran live client tests in both Claude and ChatGPT. Debugged CIMD `invalid_client` metadata-fetch failure (global `fetch`) with AI's help, applied fix, redeployed, verified both clients connect and run reports. Captured screenshots (`claude.png`, `claude2.png`, `chatgpt.png`, `chatgpt2.png`).

## Reflection

- **What I learned:** how an MCP task can keep running in the background using a Cloudflare Workflow; the client receives a task ID and can use it to check progress; how a task can pause when user confirmation is needed and continue after receiving the response.
- **What was difficult:** neither Claude nor ChatGPT exposed the Tasks handlers during testing, so I had to use Step 13 fallback tools. Also faced CIMD `invalid_client` error while connecting Claude; with AI's help traced to metadata fetch and tested fix successfully.
- **What I want to learn next:** in Step 15, how the MCP Events extension works and how it differs from the Tasks extension.

