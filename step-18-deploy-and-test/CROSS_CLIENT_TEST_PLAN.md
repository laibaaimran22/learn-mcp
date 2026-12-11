# Cross-Client Manual Test Plan (Step 18)

Server URL under test: `https://learn-mcp-step-18-production.laibaaaimran.workers.dev/mcp`
Staging URL: `https://learn-mcp-step-18-staging.laibaaaimran.workers.dev/mcp`

Clients: Claude.ai web, Claude Desktop, ChatGPT.
Capture screenshots as `claude.png` and `chatgpt.png` in the project root after a successful widget render.

Run the plan against the production URL only. Before the Claude pass, load the demo data for the signed-in company (`npm run db:seed:prod -- <org-id>`), so the tools return rows instead of "No products" and "No orders found".

## Setup
- [x] Add the server URL to each client as a remote MCP server.
- [x] Complete OAuth login and confirm the callback returns to the client.
- [x] Confirm `list_my_companies` returns at least one company.
- [x] Confirm a second account cannot see the first account's companies (tenant isolation).

## Tools (run in at least two clients)
- [x] `list_my_companies`
- [ ] `get_company_settings`
- [ ] `update_company_settings`
- [ ] `update_company_playbook`
- [ ] `list_company_members`
- [ ] `invite_member`
- [ ] `remove_member`
- [x] `find_products`
- [x] `add_to_draft`
- [x] `view_draft`
- [ ] `clear_draft`
- [ ] `submit_draft`
- [ ] `describe_schema`
- [x] `generate_sales_report`
- [ ] `start_sales_report`
- [ ] `get_report_status`
- [ ] `approve_report`
- [ ] `search_sales_policy`
- [ ] `answer_business_question`
- [ ] `list_recent_events`
- [ ] `compare_designs`
- [ ] `add_policy_document`

## Widgets
- [x] `order-form` renders and submits.
- [x] `orders-table` renders rows.
- [x] `sales-chart` renders from report data.
- [x] `task-status` renders progress.

## Notes
- Record any client-specific limitation in NOTES.md.
