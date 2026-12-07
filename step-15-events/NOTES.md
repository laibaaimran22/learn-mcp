# NOTES.md — Step 15: Events

## Live Step 15 MCP Endpoint

`https://learn-mcp-step-15.laiba-imran.workers.dev/mcp`

**Status: Deployed and tested successfully.**

My Step 15 MCP server is deployed at the endpoint above. I checked that an unauthenticated request to `/mcp` returns `401` with a `WWW-Authenticate` header.

The authentication database is D1 `learn-mcp-step-15-auth` (`08f8af96-0928-444d-b2cd-3e7f9d026234`). Migrations `0001`–`0003` have been applied for the authentication tables, and `BETTER_AUTH_SECRET` is configured as a Worker secret.

For the events feature, I used the existing Neon branch from the previous steps. It contains the `events_outbox` table created by `db/migrations/0013_events_outbox.sql`. The table has RLS and FORCE RLS enabled through `app.tenant_id`.

The Worker connects to Neon through Hyperdrive:

- Hyperdrive ID: `dc5764dcae4e436db3c5d8553da51ac0`
- Database: `neondb`
- Caching: Disabled

I also configured the Queue, DLQ, Workflow, Durable Object and KV bindings used by this step.

Screenshots captured during testing:

- `claude.png`
- `claude2.png`
- `chatgpt.png`
- `chatgpt2.png`
- `chatgpt3.png`

## What I Worked On

The main purpose of this step was to understand how an MCP server can send events when something important happens, instead of making the client repeatedly ask for updates.

I worked with two event types:

- `order.created`: Sent when a new order is created. It includes the order ID, total and customer name, but not the customer's full personal information.
- `sales.threshold_reached`: Sent when the company's monthly sales reach its configured threshold.

The implementation uses a transactional outbox. An event is first saved in the database in the same transaction as the operation that caused it. This means an event is not saved if the transaction rolls back.

A Queue is then used to publish the event separately. This helps prevent event delivery from slowing down the `create_order` tool.

Each event has a unique ID so that duplicate deliveries can be identified. The event also carries tenant information, and delivery checks that the event belongs to the company associated with the subscription.

Subscriptions and monthly threshold state are stored in the `UserState` Durable Object.

I also worked with webhook URL validation, tenant-scoped event delivery and a fallback tool called `list_recent_events`. This fallback is useful when a client does not support the Events extension.

## How I Understand the Event Flow

Here is how I understand the main flow:

1. A user creates an order using `create_order`.
2. The order and its event record are saved together in the database transaction.
3. The Queue handles publishing the event after the transaction completes.
4. The event is delivered to the appropriate subscriptions.
5. The receiving client can use the event ID to recognise a duplicate if the same event is delivered again.

I also learned that the monthly sales threshold should not generate the same alert repeatedly. The system records the last threshold sent for each month and company.

Tenant isolation is important here. An event belonging to one company must not be delivered to another company's subscription. The delivery process checks the company associated with each subscription.

The event payloads contain only the information needed by the receiving client. They do not include complete customer records or unnecessary personal data.

One limitation I found during client testing was that Claude and ChatGPT did not both use native event delivery in the same way. I therefore tested the `list_recent_events` fallback to check the available events.

## Infrastructure I Configured

These are the resources used by Step 15:

1. **D1:** `learn-mcp-step-15-auth` (`08f8af96-0928-444d-b2cd-3e7f9d026234`). I applied authentication migrations `0001`–`0003`.
2. **Queue:** `learn-mcp-step-15-events`, with a separate DLQ named `learn-mcp-step-15-events-dlq`.
3. **Neon:** I reused the existing branch from the previous steps. The `events_outbox` table was added through `0013_events_outbox.sql`, with RLS and FORCE RLS.
4. **Hyperdrive:** `dc5764dcae4e436db3c5d8553da51ac0`, with caching disabled. It is bound as `HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE`.
5. **Durable Object:** `UserState`, used for per-user subscriptions and threshold state. The `v1` SQLite migration is configured.
6. **Workflow:** `generate-sales-report-step15`, bound to the `GenerateSalesReport` class.
7. **KV:** `learn-mcp-step-15-notes` (`22a464108eb94f6f85de93d2edea8044`), bound as `SETTINGS`.
8. **Workers AI:** Used for product embeddings with `@cf/baai/bge-m3` and 1024 dimensions.
9. **Worker secret:** `BETTER_AUTH_SECRET` is configured on the deployed Worker.
10. **CIMD:** The CIMD plugin is enabled with global `fetch`.

## Verification and Testing

I checked the following items during implementation and live testing:

| Check | Result |
|---|---|
| `npm run typecheck` | Not run again during this turn. It had passed before deployment, according to the earlier verification record. |
| Unauthenticated deployed `/mcp` request | Returned `401` with `WWW-Authenticate`. |
| Live sign-up/sign-in | Returned `200`. |
| Reseeding under the real organisation ID | 757 new rows were seeded. |
| Removal of incorrectly seeded rows | 757 rows belonging to the slug-based tenant were deleted. |
| Final target tenant data | 6 customers, 8 products, 120 orders and 124 order items. |
| Product embedding backfill | 8 products for `demo-stockroom` and 8 for the real organisation. |
| Claude `list_recent_events` | Returned 2 tenant-scoped events, both `order.created`. |
| ChatGPT `list_recent_events` | Returned 2 events initially and 3 after creating another order. |
| ChatGPT semantic product search | Returned 8 results. Basmati Rice (`prod-rice`) was the best match. |
| Claude tenant-isolation check | Showed only `laiba's company` with the admin role. No other company's data was accessible. |

The product search for `"available products and rice"` returned:

- Basmati Rice — 0.5274
- Whole Wheat Flour — 0.5182
- Ground Coffee — 0.5077

The embeddings were generated using Workers AI and the `@cf/baai/bge-m3` model.

## Testing in Claude and ChatGPT

I connected the deployed Step 15 server to both clients.

**Server URL:** `https://learn-mcp-step-15.laiba-imran.workers.dev/mcp`

For Claude, I used:

`Customize → Connectors → Add custom connector`

For ChatGPT, I used:

`Settings → Connectors → Add custom MCP server`

I signed in using my own test account. The seeded organisation contains 6 customers (`cus-001` to `cus-006`), 8 products and approximately 120 orders.

The following prompts were used during testing:

- "List my customers and products, and give me a sales summary for this month."
- "Search the product catalog for rice and for something for breakfast."
- "Create an order for cus-002 Crescent Stores, 2 units of prod-rice, dated today."
- "Show my recent events."
- "Which company am I signed into, what role do I have, and can you show me anything from another company?"

### Claude Testing

I connected Claude and tested the available tools.

The customer and product lists returned the top 5 of each by all-time revenue. The December 2026 revenue shown was 2,500.

I also tested semantic product search. Basmati Rice was returned for the rice search, along with breakfast-related products such as Brown Sugar, Whole Wheat Flour, Ground Coffee and Black Tea.

I then created an order for Crescent Stores:

- Customer: Crescent Stores
- Customer ID: `cus-002`
- Product: Basmati Rice
- Product ID: `prod-rice`
- Quantity: 2
- Total: 500.00
- Order ID: `ord-af627145-52a5-4b70-8bb5-da0c059b2b9a`

The order form was confirmed successfully.

I also used `list_recent_events`. It returned two events:

- Crescent Stores — 500.00
- Amina Traders — 2,500.00

For the tenant-isolation check, Claude showed that I was signed into `laiba's company` as an admin. It did not show data from another company.

**Client limitation:** Claude did not support the Events extension in this test, so I used `list_recent_events` to read the events instead.

### ChatGPT Testing

I also connected ChatGPT and tested the server.

First, I asked it to show my recent events. It returned two published `order.created` events:

- Crescent Stores — Rs. 500.00
- Amina Traders — Rs. 2,500.00

The combined order value was Rs. 3,000.

Next, I searched for rice. ChatGPT returned 8 semantic search results, with Basmati Rice (`prod-rice`) as the best match at Rs. 250.

I then asked:

"List cus-002, then create an order for 2 units of prod-rice dated 2026-12-07."

The order form was confirmed and the order was saved:

- Order ID: `ord-8726ed3c-0ff7-45ed-983a-04ed0f88b64d`
- Customer: Crescent Stores
- Product: Basmati Rice
- Quantity: 2
- Total: Rs. 500.00

After that, I asked ChatGPT to show my recent events again. It returned three published events, with a combined order value of Rs. 3,500.

The latest Crescent Stores event showed Rs. 500.00.

**Client limitation:** ChatGPT supported webhook delivery for Events, but I did not test a native webhook subscription in this session. I read the events using the `list_recent_events` fallback.

## Problems I Faced and How They Were Fixed

### 1. Data was seeded under the wrong tenant

At first, the data was seeded using the organisation slug instead of the actual organisation ID. Because of this, reports and events were not showing the expected data.

I corrected the seeding using the real organisation ID:

`JcX6ZIAJOjYkLIVJieGGJf0i4X512TvY`

I also removed the 757 rows that had been inserted under the incorrect slug-based tenant.

After reseeding, the target tenant had 6 customers, 8 products, 120 orders and 124 order items.

### 2. Product search was returning no matches

The `find_products` tool depends on product embeddings being present in `description_embedding`.

Initially, there were no embeddings in the Neon branch, so the search returned no matching products.

I backfilled the embeddings using Workers AI and `@cf/baai/bge-m3`. I generated embeddings for 8 products in `demo-stockroom` and 8 products in my real organisation.

After this, the semantic product search started returning results, including Basmati Rice for the rice search.

### 3. Client support was not the same in both applications

I found that the clients did not provide the same Events functionality. I used `list_recent_events` as a fallback to check the events in both Claude and ChatGPT.

This helped me verify the events even though native event delivery was not exercised in these tests.

## My Involvement and AI Assistance

I used AI assistance during this step, especially for writing and understanding the implementation. I did not write the complete implementation from scratch.

The outbox table and migration, Queue producer and consumer, event emitters, monthly threshold state, webhook URL validation, fallback tool and tenant-scoped delivery checks were developed with AI assistance.

My own practical work included:

- Creating the D1 database `learn-mcp-step-15-auth`.
- Applying migrations `0001`–`0003`.
- Setting the Worker secret.
- Creating the Queue and DLQ.
- Creating the Hyperdrive configuration with caching disabled.
- Seeding the organisation using its real ID.
- Removing the incorrectly seeded slug-based tenant rows.
- Backfilling product embeddings.
- Deploying the Worker.
- Connecting and testing the server in Claude and ChatGPT.
- Capturing the screenshots from my client tests.

I also reviewed the results and used the problems I encountered to understand why the data and product search were not working initially.

The screenshots are saved as:

- `claude.png`
- `claude2.png`
- `chatgpt.png`
- `chatgpt2.png`
- `chatgpt3.png`

## Reflection

### What I learned

Before this step, I mostly understood the idea of calling a tool and getting a response. In this step, I learned how a server can also produce events when something happens, such as an order being created.

I learned why the outbox pattern is useful. The event is saved with the original database change, and the Queue handles publishing it separately. This means the order operation does not have to wait for event delivery.

I also learned why events need unique IDs and why tenant checks are important. An event should reach the correct company's subscribers, not another company's users.

### What was difficult

The biggest problem was getting the correct data to appear.

First, I had seeded the data using the organisation slug instead of the actual organisation ID. This caused reports and events to appear empty.

After fixing the tenant ID, I still had a problem with product search. I found that the products did not have embeddings, so the semantic search had nothing to compare against.

I had to correct the data seeding and backfill the embeddings before the search worked properly.

Another challenge was testing the Events functionality in different clients because their support was not identical. I used the fallback tool to check the events.

### What I want to understand better

I want to understand the transactional outbox and Queue implementation in more depth, especially how retries and duplicate delivery are handled.

I also want to learn more about how MCP clients will support native Events and webhook subscriptions in future versions.

## Practice Questions

I will answer these questions in my own words after reviewing the Step 15 README:

1. What problem does the transactional outbox pattern solve?
2. Why is the event written in the same transaction as the order?
3. What is the purpose of the Queue and DLQ?
4. Why does each event need a unique ID?
5. How does tenant isolation protect event subscriptions?
6. Why is `list_recent_events` useful when a client does not support the Events extension?
7. Why should event payloads avoid including unnecessary personal data?

## Project Defence

not made yet
