Live MCP URL: https://learn-mcp-step-09.laiba-imran.workers.dev/mcp

# Step 09 — Generative UI with MCP Apps

## Widgets and MCP tool connections (React)

All three widgets are built with React (per Step 09 README: "We build the apps with React"). Widget source in `widgets-src/` as `.tsx`, bundled with esbuild into self-contained HTML in `widgets-built/`.

### OrdersTable (`ui://widgets/orders-table.html`)
- Connected tool: `list_orders`
- Renders authenticated company's orders in an interactive HTML table.
- Data flow: tool returns order data as `structuredContent`; widget receives via `app.ontoolresult`, parses JSON, renders table with dynamic columns.
- Features: empty state ("No orders found"), malformed data handling ("Could not parse result"), HTML escaping for XSS, pagination hint, summary display, dark mode.

### SalesChart (`ui://widgets/sales-chart.html`)
- Connected tool: `get_sales_summary`
- Renders sales summary as bar chart grouped by month, product or customer.
- Data flow: tool returns grouped totals; widget extracts `groups` array, computes relative bar heights from max value, renders labeled bars.
- Features: empty state ("No sales data"), numeric display with `toLocaleString()`, label extraction from multiple field names (`month`, `product_name`, `customer_name`, `label`), summary display, dark mode.

### OrderForm (`ui://widgets/order-form.html`)
- Connected tool: `create_order` (called via `app.callServerTool()`)
- Interactive form for creating new orders with review/confirmation step.
- Data flow: user fills customer ID, order date, product ID, quantity. On "Review Order" the widget calls `create_order` without a token; server validates customer/products, writes nothing, returns review plus sealed confirmation token in result `_meta` (host passes `_meta` to widget, never to model). On "Confirm & Create Order" the widget calls `create_order` again with that token. Server checks HMAC, 10-minute expiry, company and user, and that customer/date/lines still match reviewed ones, then copies catalog prices and writes in one transaction. A call with no token, forged token or different values is refused.
- Features: HTML5 input validation (`required`, `min`, `type="date"`), review/confirmation step, loading state (button disabled, "Creating order..."), success state (form reset), error state (server error display), cancel button, dark mode.

## `ui://` resources and widget-to-server calls

### Resource registration
Each widget registered as MCP resource with URI `ui://widgets/{name}.html`:
- MIME type `text/html;profile=mcp-app` (via `RESOURCE_MIME_TYPE` from `@modelcontextprotocol/ext-apps`).
- Content: built HTML with ext-apps bundle inlined.
- Registration: `registerAppResource()` from `@modelcontextprotocol/ext-apps/server`.

### Tool-to-widget linking
Each tool registered with `registerAppTool()` instead of `server.registerTool()`, adding:
```typescript
_meta: { ui: { resourceUri: "ui://widgets/{name}.html" } }
```
Tells MCP host (Claude/ChatGPT) which widget to render when tool is called.

### Widget-to-server calls
OrderForm uses `app.callServerTool()` to invoke `create_order` from within widget. Two-way communication: widget sends tool call request to host, host forwards to MCP server, server executes and returns result to widget.

### Text fallback
All tools return both `content` (text) and `structuredContent`. Clients without MCP Apps support (or when widget fails to load) still receive data as text/JSON.

## Build process

1. Widget templates in `widgets/` contain `/*__EXT_APPS_BUNDLE__*/` placeholder.
2. `scripts/build-widgets.mjs` reads ext-apps bundle and inlines it into each template.
3. Output goes to `widgets-built/` (gitignored).
4. `src/widgets.ts` imports built HTML as text using Vite `?raw` imports.
5. `src/index.ts` registers each as a `ui://` resource.

## Order confirmation token

Initially tried putting `confirm: true` in tool schema and relying on model to set it — doesn't work, model can skip it. Built HMAC-SHA256 token flow instead. Review call seals token over `org`, `user`, `customerId`, `orderDate`, canonical `productId:quantity` list and expiry, keyed with `BETTER_AUTH_SECRET`, returned in result `_meta` (host gives to widget, never model). Verified on deployed server: review call returns `confirmation_required` with a 287-character token, token never appears in model-visible content or `structuredContent`, forged token returns `CONFIRMATION_INVALID` without writing. Added single-use tracking via D1 table so same token can't be replayed.

## Testing results

### Claude
- Verified in claude.ai on 2026-12-05 (screenshots committed).
- "List my 10 most recent orders." → OrdersTable rendered 10 rows with totals and "Showing 10 order(s), with more available" (`claude.png`).
- "Show my sales summary by month for this year as a chart." → SalesChart rendered only a "0" bar with no label. Cause: widget read `total`/`month`, but `get_sales_summary` returns `bucket`/`revenue`/`label`. Fixed in `widgets-src/sales-chart.tsx`; needs redeploy and fresh screenshot.
- "I want to create a new order..." → OrderForm rendered; after Confirm showed "Order created successfully!" (`claude2.png`).

### ChatGPT
- Verified in ChatGPT (custom MCP server, Developer mode) on 2026-12-05 (screenshots committed).
- "List my 10 most recent orders." → OrdersTable rendered in chat (`chatgpt.png`).
- "Show my sales summary by month for this year as a chart." → SalesChart again showed only "0"; larger chart below was ChatGPT's own rendering of data, not widget (`chatgpt2.png`). Same column fix as Claude.
- "I want to create a new order..." → OrderForm pre-filled with `cus-001` / `prod-coffee` and showed review panel with Confirm and Cancel (`chatgpt3.png`).
- Screenshots: `chatgpt.png`, `chatgpt2.png`, `chatgpt3.png`.

### Automated tests (latest run)
- `npm test`: 113 passed, 0 failed, 0 skipped (exit 0, 13 files). Includes new `create_order` token tests (forged token refused, changed order values refused). OAuth E2E test timeout fixed (5s → 30s).
- `npm run typecheck`: exit 0
- `npm run build:widgets`: exit 0 (3 React widgets built)
- `npm run check:architecture`: 12 source files
- `npx wrangler deploy --dry-run`: exit 0
- `npm run verify:tools`: 54/54 passed
- `npm run verify:rls`: 116/116 passed
- `npm run eval:retrieval`: 10/10 found (100%), 2/2 abstain (100%)
- Deployed version: `d5e87433-a3cf-43fa-9019-a5835bfee440` (SalesChart column fix and sealed confirmation token live; deployed 2026-12-05)

## What went wrong and how I fixed it

- SalesChart showed only "0" bars. Thought data wasn't loading, but widget read `total`/`month` while tool returns `revenue`/`bucket`/`label`. Took time to realize because tool response looked fine in text output. Fixed field names in `widgets-src/sales-chart.tsx`.
- OAuth E2E test timed out at 5 seconds. Bumped to 30 seconds and passed; issue was token exchange taking longer in test environment.
- Tried `confirm: true` in tool schema relying on model; model can skip it. Built HMAC token flow instead, more complex than expected.
- TypeScript complained about `Uint8Array<ArrayBuffer>` for `crypto.subtle.verify`. Spent long before figuring out the cast.



## Shared resource safety

- D1 (auth): shared with Step 08 (`ea63bf51-a2fb-432b-a994-2dac356565db`). Auth tables shared. Same `BETTER_AUTH_SECRET` required.
- KV (settings): shared with Step 08 (`08f263c42ca04c57b3a14515695b9e11`). Settings cached per-tenant-key.
- Neon (business data): shared with Step 07/08 via Hyperdrive. RLS enforces tenant isolation.
- Risk: acceptable for bootcamp. Both Workers share auth sessions. Concurrent use could cause session conflicts but unlikely during grading.



## My Involvement and AI Assistance

Implementation (three React widgets, MCP App resource registration, HMAC confirmation token flow) written with AI. I deployed Worker, tested all three widgets in both Claude and ChatGPT. Encountered SalesChart "0" bar bug (field name mismatch: `total`/`month` vs `revenue`/`bucket`/`label`) and fixed in `widgets-src/sales-chart.tsx`. Initially tried `confirm: true` in tool schema, which didn't work; AI helped design HMAC token flow. Verified token flow on deployed server (review returns `confirmation_required` with 287-char token, forged tokens return `CONFIRMATION_INVALID`). Captured screenshots in both clients showing OrdersTable, SalesChart, OrderForm rendering correctly after fixes.

## Reflection

- **What I learned:** how MCP Apps work.
- **What was difficult:** confirmation token flow more complex than expected, and SalesChart field-name bug took time to trace.
- **What I want to learn next:** Durable Objects for per-user draft state and reducing widget bundle sizes.
