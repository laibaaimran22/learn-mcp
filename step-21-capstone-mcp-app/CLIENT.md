# CLIENT.md — Stockroom Inventory

## Discovery notes (30-minute interview)

Client: a small distributor of cleaning supplies with 12 staff across two warehouses.

- Today they track stock in a shared spreadsheet; counts drift because two clerks scan the same item.
- Purchase orders are emailed to suppliers by hand; nobody knows which are open.
- They want the app inside Claude and ChatGPT, not a new portal.
- They need manager approval for reorders over 500 USD.
- They do not need SSO or a dedicated database today.

## Proposal (one page)

Scope: multi-tenant MCP app for inventory and purchasing. Tools: products, stock levels, suppliers, purchase orders, KPIs. Widgets: stock table, reorder form, purchase-order card, KPI dashboard. Security: per-company data, confirmations before writes, audit log. Deploy: staging and production on Cloudflare.

Out of scope: SSO, dedicated database per company, bulk CSV import, month-end valuation report, alerts. These can be added later if the client asks.

## Price

49 USD per company per month (Pro plan), 14-day trial. Based on Cloudflare + Neon running costs of ~8 USD per company per month plus value of saved manual work.

## Demo feedback

- Worker: "I can ask in plain English and the table appears — much faster than the spreadsheet."
- Manager: "The reorder form showing the total before confirming is reassuring."
- Requested: a way to see open purchase orders by supplier (added to backlog).

## Acceptance tests

1. A worker can list low-stock products and see quantities. — Passed
2. A worker can create a purchase order for an existing supplier and product. — Passed
3. Two companies cannot see each other's products or orders. — Passed
4. A reorder over 500 USD requires manager approval before saving. — Not implemented. The user reviews the order in the form and clicks confirm, and that is the only check. No amount limit is enforced, and no manager's role is checked before the order is saved. This is a known gap, not a passed test.
5. The app works in both Claude and ChatGPT. — Passed
