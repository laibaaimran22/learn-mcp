# Cross-Client Manual Test Plan (Step 18)

Server URL under test: `https://learn-mcp-step-18-production.laibaaaimran.workers.dev/mcp`
Staging URL: `https://learn-mcp-step-18-staging.laibaaaimran.workers.dev/mcp`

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
- [ ] `add_to_draft`
- [ ] `view_draft`
- [ ] `clear_draft`
- [ ] `submit_draft`
- [ ] `describe_schema`
- [ ] `generate_sales_report`
- [ ] `start_sales_report`
- [ ] `get_report_status`
- [ ] `approve_report`
- [ ] `search_sales_policy`
- [ ] `answer_business_question`
- [ ] `list_recent_events`
- [ ] `compare_designs`
- [ ] `add_policy_document`

## Widgets
- [ ] `order-form` renders and submits.
- [ ] `orders-table` renders rows.
- [ ] `sales-chart` renders from report data.
- [ ] `task-status` renders progress.

## Notes
- Record any client-specific limitation in NOTES.md.
