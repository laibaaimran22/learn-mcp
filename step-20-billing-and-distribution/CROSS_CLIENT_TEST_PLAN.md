# Cross-Client Manual Test Plan (Step 20)

Server URL under test: `https://learn-mcp-step-20-production.laibaaaimran.workers.dev/mcp`
Staging URL: `https://learn-mcp-step-20-staging.laibaaaimran.workers.dev/mcp`

Clients: Claude.ai web, Claude Desktop, ChatGPT.
Capture screenshots as `claude.png` and `chatgpt.png` in the project root after a successful widget render.

## Setup
- [x] Add the server URL to each client as a remote MCP server.
- [x] Complete OAuth login and confirm the callback returns to the client.
- [x] Confirm `list_my_companies` returns at least one company.
- [x] Confirm a second account cannot see the first account's companies (tenant isolation).

## Tools (run in at least two clients)
- [x] `get_my_plan`
- [x] `upgrade_plan`
- [ ] `list_my_companies`
- [ ] `get_company_settings`
- [ ] `update_company_settings`

## Widgets
- [ ] `order-form` renders and submits.
- [ ] `orders-table` renders rows.
- [ ] `sales-chart` renders from report data.
- [ ] `task-status` renders progress.

## Notes
- Record any client-specific limitation in NOTES.md.
