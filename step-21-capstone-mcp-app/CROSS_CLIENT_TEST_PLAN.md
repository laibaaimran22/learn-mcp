# Cross-Client Manual Test Plan (Step 21)

Server URL under test: `https://learn-mcp-step-21-production.laibaaaimran.workers.dev/mcp`
Staging URL: `https://learn-mcp-step-21-staging.laibaaaimran.workers.dev/mcp`
Dev URL: `https://learn-mcp-step-21.laibaaaimran.workers.dev/mcp`

Clients: Claude.ai web, Claude Desktop, ChatGPT.
Capture screenshots as `claude.png` and `chatgpt.png` in the project root after a successful widget render.

## Setup
- [ ] Add the server URL to each client as a remote MCP server.
- [ ] Complete OAuth login and confirm the callback returns to the client.
- [ ] Confirm `list_my_companies` returns at least one company.
- [ ] Confirm a second account cannot see the first account's companies (tenant isolation).

## Tools (run in at least two clients)
- [ ] `list_my_companies`
- [ ] `get_company_settings`
- [ ] `update_company_settings`
- [ ] `update_company_playbook`
- [ ] `list_company_members`
- [ ] `invite_member`
- [ ] `remove_member`
- [ ] `find_products`
- [ ] `list_stock_levels`
- [ ] `receive_stock`
- [ ] `add_to_draft`
- [ ] `view_draft`
- [ ] `clear_draft`
- [ ] `submit_draft`
- [ ] `describe_schema`
- [ ] `generate_inventory_report`
- [ ] `start_inventory_report`
- [ ] `get_report_status`
- [ ] `approve_report`
- [ ] `search_supplier_terms`
- [ ] `answer_inventory_question`
- [ ] `list_recent_events`
- [ ] `compare_designs`
- [ ] `add_policy_document`
- [ ] `get_my_plan`
- [ ] `upgrade_plan`

## Widgets
- [ ] `order-form` renders and submits.
- [ ] `orders-table` renders rows.
- [ ] `sales-chart` renders from report data.
- [ ] `task-status` renders progress.

## Results
Recorded 2026-12-10 from the user's pasted ChatGPT and Claude runs.

| Client | Tool/widget | Result | Notes |
|---|---|---|---|
| ChatGPT | list_my_companies | PASS | laiba imran's company, admin, ID 1AgC55D9cUeji0p4jlnJeVW9gaEanqiW |
| ChatGPT | list_purchase_orders | PASS (empty) | 0 orders; orders-table widget rendered (step-21-b) |
| ChatGPT | get_inventory_summary (monthly revenue) | PASS (empty) | $0.00 total; sales-chart widget rendered |
| ChatGPT | generate_inventory_report | PASS | Q4 2026, no sales; task-status widget rendered |
| Claude | list_my_companies | PASS | laiba imran's company, admin |
| Claude | get_company_settings | PASS | threshold 0 USD, then set to 50000 |
| Claude | update_company_settings | PASS | threshold now 50,000 USD |
| Claude | find_products (breakfast) | PASS (no match) | no breakfast items in catalogue |
| Claude | create_purchase_order | FAIL (expected) | cus-002 is not a customer in this company |
| Claude | list_purchase_orders | PASS (empty) | 0 orders |
| Claude | answer_inventory_question (revenue) | PASS (empty) | no sales rows |
| Claude | generate_inventory_report | PASS | Q4 2026, no sales |
| Both | order-form widget | NOT VERIFIED | order creation failed because cus-002 is not a customer |
| Both | orders-table widget | PASS | rendered in ChatGPT (0 rows) |
| Both | sales-chart widget | PASS | rendered in ChatGPT ($0) |
| Both | task-status widget | PASS | rendered in ChatGPT |
| ChatGPT | Tenant isolation (second account) | PASS | empty data, no first-account leak; Claude not tested |

Note: this run used a company (ID 1AgC55D9cUeji0p4jlnJeVW9gaEanqiW) with no orders or sales data, so widgets show empty states. This differs from the earlier manual eval (30 prompts) which used an org with 120 orders. Tools themselves returned correct empty results with no errors.

Screenshots captured: claude.png and chatgpt.png in the step folder. Each shows three widgets (orders-table, order-form, kpi-card) in one chat. claude.png shows populated data (signed in as the org with 120 orders). chatgpt.png shows empty state (signed in as the org with 0 orders).

## Tenant isolation test (second account)

Status: PARTIAL PASS (2026-12-11). Tested in ChatGPT only. Claude not tested.

Second account: a new email (not the first account). First account company ID: 1AgC55D9cUeji0p4jlnJeVW9gaEanqiW (120 orders, products, events).

Prompts run in ChatGPT as the second account:
1. "Find products in my company." -> 0 products found.
2. "List purchase orders." -> 0 orders found.
3. "Get company settings." -> USD, January fiscal year start, sales threshold 0.
4. "Show my recent events." -> 0 events found.

Expected: the second account sees only its own company and its own data. No product, order, setting, or event from the first account appears.

Result: PASS in ChatGPT. The second account saw empty data (0 products, 0 orders, 0 events) and different settings (threshold 0). No first-account data leaked.
Notes: ChatGPT only. Claude not tested. Second account company ID not recorded (list_my_companies output not captured). Recommend re-running in Claude and recording the company ID for stronger evidence.
Date run: 2026-12-11
