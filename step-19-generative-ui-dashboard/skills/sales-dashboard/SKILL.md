---
name: sales-dashboard
description: Build an intent-driven sales dashboard. Use when the user asks for a dashboard, KPIs, charts, or reports about sales. Compose the right widget from the library (kpi-card, sales-chart, orders-table, report) with live Neon data.
---

# Sales Dashboard

## When to use this skill

Use this skill when the user asks "how did we do", "show me sales", "dashboard", or any varied sales question. The model chooses the widget, not a fixed screen.

## Intent mapping

- "How did we do last quarter?" -> get_sales_kpis for total revenue and order count, plus get_sales_summary grouped by month.
- "KPIs" or "headline numbers" -> get_sales_kpis.
- "Monthly review" or "report" -> get_sales_report.
- "Top products" -> sales-chart grouped by product.
- "Recent orders" -> orders-table.
- "Monthly review" -> report widget with narrative summary.

## Rules

- Call get_sales_summary, get_sales_kpis, get_sales_report or list_orders for data first.
- Use only approved widget types from the library.
- Never send raw HTML; rely on the registered widgets.
- Keep all data scoped to the authenticated company.
