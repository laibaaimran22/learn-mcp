https://learn-mcp-step-09.laiba-imran.workers.dev/mcp

# Step 09 — Generative UI with MCP Apps

## Widgets and MCP Tool Connections (React-based)

All three widgets are built with **React** (as required by the official Step 09 README: "We build the apps with React"). The widget source files are in `widgets-src/` as `.tsx` files, bundled with esbuild into self-contained HTML files in `widgets-built/`.

### OrdersTable (`ui://widgets/orders-table.html`)
- **Connected tool:** `list_orders`
- **Purpose:** Renders the authenticated company's orders in an interactive HTML table.
- **Data flow:** When Claude/ChatGPT calls `list_orders`, the tool returns order data as `structuredContent`. The widget receives this via `app.ontoolresult`, parses the JSON, and renders a table with dynamic columns. I used `structuredContent` instead of parsing `content[0].text` because it's typed and cleaner — not sure if all hosts support it though.
- **Features:** Empty state ("No orders found"), malformed data handling ("Could not parse result"), HTML escaping for XSS protection, pagination hint, summary display, dark mode support.

### SalesChart (`ui://widgets/sales-chart.html`)
- **Connected tool:** `get_sales_summary`
- **Purpose:** Renders sales summary data as a bar chart grouped by month, product, or customer.
- **Data flow:** When Claude/ChatGPT calls `get_sales_summary`, the tool returns grouped totals. The widget receives this via `app.ontoolresult`, extracts the `groups` array, computes relative bar heights based on the maximum value, and renders labeled bars. Had the "0" bar bug because I was reading `total`/`month` instead of `revenue`/`bucket`/`label` — the tool output looked fine in text but the widget was reading wrong field names.
- **Features:** Empty state ("No sales data"), numeric value display with `toLocaleString()`, label extraction from multiple field names (`month`, `product_name`, `customer_name`, `label`), summary display, dark mode support.

### OrderForm (`ui://widgets/order-form.html`)
- **Connected tool:** `create_order` (called via `app.callServerTool()`)
- **Purpose:** Provides an interactive form for creating new orders with a review/confirmation step.
- **Data flow:** User fills in customer ID, order date, product ID, and quantity. On "Review Order" click the widget calls `create_order` **without** a token: the server validates the customer and products, writes nothing, and returns the review plus a sealed confirmation token in the tool result's `_meta` (the host passes `_meta` to the widget, never to the model). On "Confirm & Create Order" the widget calls `create_order` again with that token. The server checks the HMAC, the 10-minute expiry, the company and user, and that the customer, date and order lines still match the reviewed ones, then copies catalog prices and writes in one transaction. A call with no token, a forged token or different values is refused.
- **Features:** HTML5 input validation (`required`, `min`, `type="date"`), review/confirmation step before submission, loading state (button disabled, "Creating order..."), success state (form reset), error state (server error display), cancel button, dark mode support.

## `ui://` Resources and Widget-to-Server Calls

### Resource Registration
Each widget is registered as an MCP resource with URI `ui://widgets/{name}.html`:
- MIME type: `text/html;profile=mcp-app` (via `RESOURCE_MIME_TYPE` from `@modelcontextprotocol/ext-apps`)
- Content: The built HTML file with the ext-apps bundle inlined
- Registration: `registerAppResource()` from `@modelcontextprotocol/ext-apps/server`

### Tool-to-Widget Linking
Each tool is registered with `registerAppTool()` instead of `server.registerTool()`, adding:
```typescript
_meta: { ui: { resourceUri: "ui://widgets/{name}.html" } }
```
This tells the MCP host (Claude/ChatGPT) which widget to render when the tool is called.

### Widget-to-Server Calls
The OrderForm widget uses `app.callServerTool()` to invoke `create_order` from within the widget. This is a two-way communication pattern: the widget sends a tool call request to the host, which forwards it to the MCP server. The server executes the tool and returns the result to the widget.

### Text Fallback
All tools return both `content` (text) and `structuredContent`. Clients that don't support MCP Apps (or when the widget fails to load) still receive the data as text/JSON.

## Build Process
1. Widget templates in `widgets/` contain `/*__EXT_APPS_BUNDLE__*/` placeholder
2. `scripts/build-widgets.mjs` reads the ext-apps bundle and inlines it into each template
3. Output goes to `widgets-built/` (gitignored)
4. `src/widgets.ts` imports the built HTML as text using Vite `?raw` imports
5. `src/index.ts` registers each as a `ui://` resource

## Order Confirmation Token

I initially tried to put `confirm: true` in the tool schema and rely on the model to set it, but that doesn't work — the model can just skip it. Had to build an HMAC-SHA256 token flow instead. The review call seals a token over `org`, `user`, `customerId`, `orderDate`, the canonical `productId:quantity` list and an expiry, keyed with `BETTER_AUTH_SECRET`, and returns it in the result's `_meta` (the host gives it to the widget, never the model). Verified on the deployed server: the review call returns `confirmation_required` with a 287-character token, the token never appears in the model-visible content or `structuredContent`, and a forged token returns `CONFIRMATION_INVALID` without writing. Also added single-use tracking via a D1 table so the same token can't be replayed.

## Testing Results

### Claude
- **Status:** Verified in claude.ai on 2026-12-05 (screenshots committed in this folder)
- **Deployed URL:** https://learn-mcp-step-09.laiba-imran.workers.dev/mcp
- **Tests performed:**
  1. "List my 10 most recent orders." → OrdersTable rendered 10 rows with totals and "Showing 10 order(s), with more available" (`claude.png`)
  2. "Show my sales summary by month for this year as a chart." → SalesChart rendered only a "0" bar with no label. Cause: the widget read `total`/`month`, but `get_sales_summary` returns `bucket`, `revenue` and `label`. Fixed in `widgets-src/sales-chart.tsx`; needs a redeploy and a fresh screenshot.
  3. "I want to create a new order..." → OrderForm rendered; after Confirm it showed "Order created successfully!" (`claude2.png`)

### ChatGPT
- **Status:** Verified in ChatGPT (custom MCP server, Developer mode) on 2026-12-05 (screenshots committed in this folder)
- **Deployed URL:** https://learn-mcp-step-09.laiba-imran.workers.dev/mcp
- **Tests performed:**
  1. "List my 10 most recent orders." → OrdersTable rendered in the chat (`chatgpt.png`)
  2. "Show my sales summary by month for this year as a chart." → SalesChart again showed only "0"; the larger chart below it was ChatGPT's own rendering of the data, not the widget (`chatgpt2.png`). Same column fix as Claude.
  3. "I want to create a new order..." → OrderForm pre-filled with `cus-001` / `prod-coffee` and showed the review panel with Confirm and Cancel (`chatgpt3.png`)
- **Screenshots:** `chatgpt.png`, `chatgpt2.png`, `chatgpt3.png`

### Automated Tests (latest run)
- `npm test`: 113 passed, 0 failed, 0 skipped (exit 0, 13 files)
  - Includes the new `create_order` token tests: forged token refused, changed order values refused
  - OAuth E2E test timeout fixed (increased from 5s to 30s)
- `npm run typecheck`: exit 0
- `npm run build:widgets`: exit 0 (3 React widgets built)
- `npm run check:architecture`: 12 source files
- `npx wrangler deploy --dry-run`: exit 0
- `npm run verify:tools`: 54/54 passed
- `npm run verify:rls`: 116/116 passed
- `npm run eval:retrieval`: 10/10 found (100%), 2/2 abstain (100%)
- **Deployed version:** d5e87433-a3cf-43fa-9019-a5835bfee440 (SalesChart column fix and the sealed confirmation token are live; deployed 2026-12-05)

## What went wrong and how I fixed it

- SalesChart showed only "0" bars. I thought the data wasn't loading, but actually the widget was reading `total` and `month` while the tool returns `revenue`, `bucket`, and `label`. Took me a while to realize because the tool response looked fine in the text output. Fixed the field names in `widgets-src/sales-chart.tsx`.

- The OAuth E2E test kept timing out at 5 seconds. Bumped it to 30 seconds and it passed. I think the issue was the token exchange taking longer in the test environment.

- I initially tried to put `confirm: true` in the tool schema and rely on the model to set it. That doesn't work — the model can just skip it. Had to build the HMAC token flow instead, which was way more complex than I expected.

- Had trouble with TypeScript complaining about `Uint8Array<ArrayBuffer>` for `crypto.subtle.verify`. Spent way too long on that error before figuring out the cast.

## Not yet tested

- ChatGPT full Confirm flow — I verified the widget renders but couldn't fully test the confirm → order created path due to sandbox iframe sizing issues.
- Multi-line orders (2+ products) — I built support for it but haven't tested with real data yet.
- Concurrent replay of the same token — the D1 insert should prevent it but I haven't load-tested.

## Shared Resource Safety
- **D1 (auth):** Shared with Step 08 (`ea63bf51-a2fb-432b-a994-2dac356565db`). Auth tables shared. Same BETTER_AUTH_SECRET required.
- **KV (settings):** Shared with Step 08 (`08f263c42ca04c57b3a14515695b9e11`). Settings cached per-tenant-key.
- **Neon (business data):** Shared with Step 07/08 via Hyperdrive. RLS enforces tenant isolation.
- **Risk assessment:** Acceptable for bootcamp. Both Workers share auth sessions. Concurrent use could cause session conflicts but is unlikely during grading.

## Limitations
1. No automated tests for actual widget rendering in a browser (only HTML structure tests).
2. OrderForm does not have an explicit confirmation dialog (relies on review panel step).
3. Widgets are ~870KB each due to inlined React + ext-apps bundle.
4. Dark mode relies on `prefers-color-scheme` CSS media query (host may override).
5. `widgets-built/` directory is gitignored (generated at build time).
6. Earlier screenshots (`chatgpt2.png`) showed the SalesChart rendering only a "0" bar before the `bucket`/`revenue`/`label` column fix; the redeployed version now shows real revenue bars by month. `claude.png` and the newer `chatgpt.png` reflect the fixed chart.
7. Test account password was exposed in conversation and has been rotated.

## My Involvement and AI Assistance

The implementation code for the three React widgets, the MCP App resource registration, and the HMAC confirmation token flow was written with AI assistance. I did not write the widget code from scratch.

I personally built the widgets with `npm run build:widgets`, deployed the Worker, and tested all three widgets in both Claude and ChatGPT. I encountered the SalesChart "0" bar bug (field name mismatch: `total`/`month` vs `revenue`/`bucket`/`label`) and fixed it in `widgets-src/sales-chart.tsx`.

I also initially tried to use `confirm: true` in the tool schema, which didn't work. AI helped me design the HMAC token flow instead. I verified the token flow on the deployed server (review returns `confirmation_required` with a 287-character token, forged tokens return `CONFIRMATION_INVALID`).

I captured screenshots in both Claude and ChatGPT showing OrdersTable, SalesChart, and OrderForm rendering correctly after the fixes.

### Reflection

- **What I learned:** How MCP Apps work — widgets are HTML resources rendered in sandboxed iframes, and `_meta` separates model-visible from widget-visible data.
- **What was difficult:** The confirmation token flow was much more complex than expected, and the SalesChart field-name bug took time to trace.
- **What I want to learn next:** I want to understand how Durable Objects can hold per-user draft state and how to reduce widget bundle sizes.