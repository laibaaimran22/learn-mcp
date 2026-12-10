`https://learn-mcp-step-19-production.laibaaaimran.workers.dev/mcp`

# NOTES.md — Step 19: Generative UI Dashboard

## Live Step 19 MCP Endpoint

`https://learn-mcp-step-19-production.laibaaaimran.workers.dev/mcp`

Status: Deployed to dev, staging and production. Tests pass (24 files, 183 tests). Architecture check passes. Cross-client screenshots saved as `claude.png`, `claude2.png`, `chatgpt.png` and `chatgpt2.png`. Defence video pending.

Defence video status: Will record after completing the project.

## Cross-client tests

- Claude: `claude.png` and `claude2.png` saved. Tested sales chart, orders table and tenant isolation. Chart month order fixed; 
- ChatGPT: `chatgpt.png` and `chatgpt2.png` saved. Tested sales chart, orders table and tenant isolation. ChatGPT also renders its own extra summary and chart.

## Environments

- Dev: `https://learn-mcp-step-19.laibaaaimran.workers.dev/mcp`
- Staging: `https://learn-mcp-step-19-staging.laibaaaimran.workers.dev/mcp`
- Production: `https://learn-mcp-step-19-production.laibaaaimran.workers.dev/mcp`

## Verification

| Check | Result |
|---|---|
| `npm test` | 24 files, 183 tests passed. |
| `npm run check:architecture` | Passed. |
| `npm run build:widgets` | 6 widgets built. |
| Widgets | sales-chart, orders-table, order-form, task-status, kpi-card, report. |
| Tools wired to widgets | get_sales_summary, list_orders, create_order, get_sales_kpis, get_sales_report. |

## Reflection

**What I learned:** generative UI works best when each intent maps to a small, well-described widget and the server keeps the data scoped to the company.

**What was hard:** the chart bars did not show until the CSS height was fixed, and Claude cached the old widget.

**What I will learn next:** how to map more intents to the KPI and report widgets and test them in both clients.