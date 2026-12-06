---
name: monthly-sales-review
description: Prepare a monthly sales review for the authenticated company. Use when asked to review, summarize, or report on a month's sales. Orchestrates get_sales_summary, list_orders and get_company_settings to produce a narrative with recommendations.
---

# Monthly Sales Review

## When to use this skill

Use this skill when the user asks for a monthly sales review, a sales summary for a period, or a report on how the company performed over a month. This skill orchestrates several tools to produce a coherent narrative.

## Steps

1. **Read company settings first.** Call `get_company_settings` to learn the company's currency, fiscal year start, and sales threshold. Use these to frame all numbers.

2. **Get the sales summary.** Call `get_sales_summary` with `groupBy: "month"` for the requested period. If the user didn't specify dates, use the current month. Also call with `groupBy: "product"` and `groupBy: "customer"` for the top 5 each.

3. **Get recent orders.** Call `list_orders` with a date range matching the period, limit 25. Note the `hasMore` flag.

4. **Write the narrative.** Structure the review as:
   - **Headline**: One sentence on overall performance (total revenue, order count, trend vs. prior period if available).
   - **By product**: Top 3 products by revenue, with share of total.
   - **By customer**: Top 3 customers, noting concentration risk if one customer exceeds 30%.
   - **Anomalies**: Any month-over-month change greater than 20%, or any order above the sales threshold.
   - **Recommendations**: 2-3 actionable suggestions based on the data.

5. **Use widgets.** When available, the sales chart widget renders automatically from `get_sales_summary`. Reference it in your narrative.

## Rules

- Never invent numbers. Every figure must come from a tool result.
- If a tool returns no data, say so explicitly rather than guessing.
- Respect the company's currency code from settings.
- Do not expose other companies' data; all tools are already scoped to the authenticated company.