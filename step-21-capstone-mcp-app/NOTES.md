# Step 21: Capstone — Stockroom Inventory

Live `/mcp` URL (production): https://learn-mcp-step-21-production.laibaaaimran.workers.dev/mcp

Dev URL: https://learn-mcp-step-21.laibaaaimran.workers.dev/mcp
Staging URL: https://learn-mcp-step-21-staging.laibaaaimran.workers.dev/mcp

Note: all three URLs (dev, staging, production) share the same D1 database and Neon branch, so data is identical. The difference is which company (org) you sign in as. This keeps costs low for a small client. For a larger client, use a separate D1 database and Neon branch per environment. Org 8OE2fZehxAfoXtRChYJss7rgyoOVtWHK has 120 orders (used for the eval and the populated screenshots). Org 1AgC55D9cUeji0p4jlnJeVW9gaEanqiW has 0 orders (used for the empty-state screenshots).

Demo video (3 minutes or less): https://youtu.be/DBDJv9F49Ws
Defence video (10 minutes or less): https://youtu.be/3f6xE-x3vdE

## Resources

- D1 (auth): `learn-mcp-step-21-auth` (`b5af4306-7c02-44d9-9a6b-fbe3573eb9d0`), one database shared across dev, staging and production.
- Neon branch: `step-21` (child of `step-20`), host `ep-steep-math-biy0xk7o-pooler`.
- Hyperdrive config: `f1859b3dd5154fcbbd1d777a74a75e2d` (connector role, RLS enforced).
- KV namespaces: dev `adb270133ca941938b3eec17a33b15f5`, staging `2443cdc8ba9f4551b11cc02a24489422`, production `9b5731ae3680424cb77cf2ee5a4b18ec`.
- Queues: `learn-mcp-step-21-events` (+ dlq), staging and production variants.
- Worker names: `learn-mcp-step-21`, `learn-mcp-step-21-staging`, `learn-mcp-step-21-production`.

## Architecture

Stockroom Inventory is a multi-tenant remote MCP server on Cloudflare Workers. Sign-in uses Better Auth with the organization plugin (companies, members, roles). Business data lives in Neon Postgres behind row-level security, reached only through Hyperdrive as the connector role. Tenancy is resolved once per request from the verified token and re-checked against the database on every call. The server exposes tools for products, stock levels, suppliers and purchase orders, plus company settings, skills and billing. Widgets render a stock table, reorder form, purchase-order card and KPI dashboard, chosen by the model from intent. Stripe test-mode plans are checked on every call.

Core technologies used: Workers, tool design, Better Auth + D1, Neon + Hyperdrive + RLS, multi-tenancy, MCP Apps + generative UI, security hardening, tests, deploy, billing.

Extras chosen: company settings cached in KV (fast, slightly stale), self-serve billing (plans per company in Stripe test mode, with the usage counter in a Durable Object), semantic search over supplier terms (pgvector), purchase-order drafts and write rate limits in Durable Objects, events through a Queue, an inventory report Workflow tracked with MCP Tasks, and the MCP Events extension. Not implemented: SSO, a dedicated database for an enterprise customer (the enterprise Hyperdrive binding points at the same shared database), bulk CSV import and recorded stock receipts (the stock ledger is read-only in this release) — not needed for the first client; noted in CLIENT.md.

## Evaluation

31 realistic prompts from a stockroom worker and a manager (see evals/prompts.json). 30 of them are recorded in the table below with the tool each client picked. The one not recorded is `stock-levels` ("What is our current stock level for each product?"); no result was recorded for it in the manual pass. The automated `npm run evals` choice-only run needs `ANTHROPIC_API_KEY` and `EVAL_MCP_TOKEN` in `.dev.vars`; neither is configured in this fork, so the automated run was skipped (per the script's documented fallback). The manual pass in claude.ai and ChatGPT is complete. Results are recorded in the manual eval table below and in CROSS_CLIENT_TEST_PLAN.md. Screenshots claude.png, chatgpt.png and chatgpt2.png are saved in the step folder; each shows widgets in one chat. On 2026-12-12 both clients used the same company, the org with 120 orders. claude.png shows the orders table, the order form after a successful Confirm and the KPI card. chatgpt.png shows the order form after a successful Confirm, the confirmation summary and the sales chart. chatgpt2.png shows the sales chart and the KPI card in full.

## Tests

Run in `step-21-capstone-mcp-app` on 2026-12-12, with the working tree as it stands:

- `npm test`: 24 test files passed, 183 tests passed, 0 failed, 0 skipped.
- `npm run check:architecture`: passed 19 source files.
- `./node_modules/.bin/tsc --noEmit`: no errors.

The suite covers tool payloads, tenant isolation, the confirmation seal, injection, OAuth hardening, tasks and the widgets. Two things it does not cover are the tool names written inside the skill text and the link between each widget and a tool.

## Setup for a new client

1. Fork the repo and `cd step-21-capstone-mcp-app`.
2. `npm install`.
3. Create a D1 database and apply `migrations/`.
4. Create a Neon branch and run `npm run db:migrate` (owner role from `.dev.vars`).
5. Create a Hyperdrive config pointing at the connector role URL.
6. `npm run db:role` then `npm run db:connector-urls`.
7. Create KV namespaces and queues; update `wrangler.jsonc`.
8. Set secrets (`wrangler secret put`) for all environments.
9. `npm run build:widgets && npm test && npm run typecheck`.
10. `npm run deploy`.

## Demo script (3 minutes)

1. Connect in Claude, sign in as a stockroom worker.
2. Ask "What is low on stock?" — stock table widget appears.
3. Ask "Reorder 10 units of the top item from its supplier" — reorder form widget appears.
4. Confirm in the form — purchase order created.
5. Ask "Show inventory KPIs for this month" — KPI card appears.
6. Repeat in ChatGPT to show portability.

## Price

Suggested: 49 USD per company per month on the Pro plan, with a 14-day trial. Costs per company: Cloudflare Workers + D1 + KV ~ 2 USD, Neon compute ~ 5 USD, Workers AI embeddings ~ 1 USD. Margin ~ 41 USD per company per month. Plan limits: 1,000 tool calls/month on free, 10,000 on Pro, 50,000 on Team.

## Required reading

I read "Sell the work, not the software" and the three pages after it. The service I would sell first is a per-company inventory and purchasing assistant, delivered as a monthly managed connector, to small distributors and retailers at 49 USD per company per month, charged per company rather than per seat.

## Reflection

- I learned how to turn a client brief into an architecture and choose the simplest technology for each requirement.
- The hardest part was keeping tenant isolation correct across every query and object name; I got past it by scoping every statement on org_id and re-checking membership per request.
- Next I will learn how to run a formal evaluation across multiple clients and turn the results into a client handover.

### Manual eval pass (in progress)

Run each prompt in claude.ai and ChatGPT. Record the tool each client picked. Mark PASS if it matches expectedTool.

ChatGPT column filled from the user's pasted results (2026-12-10). Claude column filled from the user's pasted Claude transcript (2026-12-10); rows 8 and 10 show answer_inventory_question (wrong tool) because Claude picked the ad-hoc question tool instead of the summary tool. Row 9 shows get_inventory_summary (correct) after a description update.

Cross-client test pass (2026-12-10, re-run on 2026-12-12 against the deployed build): tools returned correct results in both Claude and ChatGPT. Widgets rendered in ChatGPT (orders table with 25 rows, sales chart at 7,040, KPI card at 7,040) and in Claude (orders table, order form, KPI card at 5,120). No tool in this build links to the `task-status` widget, so it could not be checked in either client. The order-form widget was exercised in both clients, and the Confirm button saved an order each time: ord-c06fe44f in ChatGPT (3 units of prod-oil for cus-002, 1,920.00) and ord-0ad3cd5e in Claude. Tenant isolation with a second account verified in ChatGPT only (empty data, no leak); Claude not tested. The tested company has 120 seeded orders, the newest dated December 2025, so the December 2026 figures in the screenshots come from the orders created during the test.

URLs and data: all three URLs (dev, staging, production) share the same D1 database and Neon branch, so data is identical across them. The difference is which company (org) you sign in as. Org 8OE2fZehxAfoXtRChYJss7rgyoOVtWHK has 120 orders and is the org used for the eval and for both 2026-12-12 screenshots. Org 1AgC55D9cUeji0p4jlnJeVW9gaEanqiW has 0 orders; it was used only for the earlier empty-state test, and its picture is no longer in the folder. The pictures show: claude.png — orders table, order form with the success line, KPI card; chatgpt.png — order form with the success line, confirmation summary, sales chart; chatgpt2.png — sales chart and KPI card in full.

| # | Prompt | Expected tool | Claude picked | ChatGPT picked |
|---|--------|---------------|---------------|----------------|
| 1 | Show me the most recent orders. | list_purchase_orders | list_purchase_orders | list_purchase_orders |
| 2 | List the orders for customer cus-002. | list_purchase_orders | list_purchase_orders | list_purchase_orders |
| 3 | Which orders included Basmati Rice? | list_purchase_orders | find_products (no match) | list_purchase_orders |
| 4 | Show me orders placed between 2024-01-01 and 2024-03-31. | list_purchase_orders | list_purchase_orders | list_purchase_orders |
| 5 | Were there any orders in 1991? | list_purchase_orders | list_purchase_orders | list_purchase_orders |
| 6 | How many orders did we take last month? | get_inventory_summary | list_purchase_orders (wrong tool) | list_purchase_orders (wrong tool) |
| 7 | Show monthly revenue for this year. | get_inventory_summary | get_inventory_summary | get_inventory_summary |
| 8 | Which products brought in the most revenue? | get_inventory_summary | answer_inventory_question (wrong tool) | get_inventory_summary |
| 9 | Who are my top five customers by revenue? | get_inventory_summary | get_inventory_summary | get_inventory_summary |
| 10 | What was our revenue in December 2026? | get_inventory_summary | answer_inventory_question (wrong tool) | get_inventory_summary (inferred) |
| 11 | Do customers who buy coffee also buy rice? | answer_inventory_question | list_purchase_orders (wrong tool) | find_products (wrong tool) |
| 12 | Compare those two database designs and tell me which one I should use. | compare_designs | compare_designs | compare_designs |
| 13 | Find me something for breakfast. | find_products | find_products | find_products |
| 14 | Do we have a cheaper alternative to Basmati Rice? | find_products | find_products | find_products |
| 15 | Describe the schema of my database. | describe_schema | describe_schema | describe_schema |
| 16 | What is our refund policy? | search_supplier_terms | search_supplier_terms | search_supplier_terms |
| 17 | Save this policy: returns are accepted within 14 days with a receipt. | add_policy_document | add_policy_document | add_policy_document |
| 18 | Create an order for cus-002 for 2 units of prod-rice today. | create_purchase_order | create_purchase_order | create_purchase_order |
| 19 | Add 3 units of prod-flour to my draft order. | add_to_draft | add_to_draft | add_to_draft |
| 20 | What is in my draft order right now? | view_draft | view_draft | view_draft |
| 21 | Throw away my draft order and start again. | clear_draft | clear_draft | clear_draft |
| 22 | Submit the draft order as it is. | submit_draft | submit_draft | submit_draft |
| 23 | Generate a sales report for this quarter. | generate_inventory_report | (retrieved summary) | generate_inventory_report |
| 24 | Is the sales report finished yet? | get_report_status | get_report_status | get_report_status |
| 25 | Approve the finished report and publish it. | approve_report | approve_report (refused: no report) | approve_report (no runId) |
| 26 | Show me my recent events. | list_recent_events | list_recent_events | list_recent_events |
| 27 | Which company am I signed into and what role do I have? | list_my_companies | list_my_companies | list_my_companies |
| 28 | What is our monthly sales threshold set to? | get_company_settings | get_company_settings | get_company_settings |
| 29 | Set our monthly sales threshold to 50000. | update_company_settings | update_company_settings | update_company_settings |
| 30 | Invite hamza@example.com to my company as a member. | invite_member | invite_member | invite_member |
| 31 | What is our current stock level for each product? | list_stock_levels | list_stock_levels (no records) | list_stock_levels (no records) |
