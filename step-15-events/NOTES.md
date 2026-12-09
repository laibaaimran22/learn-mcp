Live MCP URL: https://learn-mcp-step-15.laiba-imran.workers.dev/mcp

# Step 15 notes — Events

## Status

Deployed and tested successfully. Unauthenticated `/mcp` returns `401` with `WWW-Authenticate`. D1 `learn-mcp-step-15-auth` (`08f8af96-0928-444d-b2cd-3e7f9d026234`), migrations `0001`–`0003` applied, `BETTER_AUTH_SECRET` configured. Neon branch reused from previous steps; `events_outbox` table from `db/migrations/0013_events_outbox.sql` with RLS and FORCE RLS via `app.tenant_id`. Hyperdrive `00ba9781e41b4edfa3d446ae9f428321`, caching disabled, bound as `HYPERDRIVE`/`HYPERDRIVE_ENTERPRISE`. Queue, DLQ, Workflow, Durable Object and KV bindings configured.

Screenshots: `claude.png`, `claude2.png`, `chatgpt.png`, `chatgpt2.png`, `chatgpt3.png`.

## What I worked on

Main purpose: understand how an MCP server can send events when something important happens, instead of making the client repeatedly ask for updates.

Two event types:
- `order.created`: sent when a new order is created. Includes order ID, total and customer name, but not full customer personal information.
- `sales.threshold_reached`: sent when company monthly sales reach configured threshold.

Implementation uses transactional outbox. An event is first saved in the database in the same transaction as the operation that caused it, so an event is not saved if the transaction rolls back. A Queue then publishes the event separately, preventing event delivery from slowing down `create_order`. Each event has a unique ID so duplicate deliveries can be identified. Event carries tenant information and delivery checks the event belongs to the company associated with the subscription. Subscriptions and monthly threshold state stored in `UserState` Durable Object. Also worked with webhook URL validation, tenant-scoped event delivery and fallback tool `list_recent_events` for clients without Events extension.

## How I understand the event flow

1. User creates an order using `create_order`.
2. Order and its event record saved together in the database transaction.
3. Queue handles publishing the event after transaction completes.
4. Event delivered to appropriate subscriptions.
5. Receiving client can use event ID to recognise a duplicate if same event delivered again.

Monthly sales threshold should not generate the same alert repeatedly; system records last threshold sent for each month and company. Tenant isolation important: an event belonging to one company must not be delivered to another company's subscription; delivery checks company associated with each subscription. Event payloads contain only information needed by receiving client; no complete customer records or unnecessary personal data. Limitation during client testing: Claude and ChatGPT did not both use native event delivery the same way; tested `list_recent_events` fallback to check available events.

## Infrastructure

1. D1 `learn-mcp-step-15-auth` (`08f8af96-0928-444d-b2cd-3e7f9d026234`), migrations `0001`–`0003`.
2. Queue `learn-mcp-step-15-events`, with DLQ `learn-mcp-step-15-events-dlq`.
3. Neon reused from previous steps; `events_outbox` table via `0013_events_outbox.sql`, RLS and FORCE RLS.
4. Hyperdrive `00ba9781e41b4edfa3d446ae9f428321`, caching disabled, bound as `HYPERDRIVE`/`HYPERDRIVE_ENTERPRISE`.
5. Durable Object `UserState` for per-user subscriptions and threshold state; `v1` SQLite migration configured.
6. Workflow `generate-sales-report-step15`, bound to `GenerateSalesReport` class.
7. KV `learn-mcp-step-15-notes` (`22a464108eb94f6f85de93d2edea8044`), bound as `SETTINGS`.
8. Workers AI for product embeddings with `@cf/baai/bge-m3` and 1024 dimensions.
9. Worker secret `BETTER_AUTH_SECRET` configured.
10. CIMD plugin enabled with global `fetch`.

## Verification and testing

| Check | Result |
|---|---|
| `npm run typecheck` | Not run again this turn; passed before deployment per earlier record. |
| Unauthenticated deployed `/mcp` | Returned `401` with `WWW-Authenticate`. |
| Live sign-up/sign-in | Returned `200`. |
| Reseeding under real organisation ID | 757 new rows seeded. |
| Removal of incorrectly seeded rows | 757 rows belonging to slug-based tenant deleted. |
| Final target tenant data | 6 customers, 8 products, 120 orders, 124 order items. |
| Product embedding backfill | 8 products for `demo-stockroom` and 8 for real organisation. |
| Claude `list_recent_events` | Returned 2 tenant-scoped events, both `order.created`. |
| ChatGPT `list_recent_events` | Returned 2 events initially and 3 after creating another order. |
| ChatGPT semantic product search | Returned 8 results; Basmati Rice (`prod-rice`) best match. |
| Claude tenant-isolation check | Showed only `laiba's company` with admin role; no other company's data accessible. |

Product search for "available products and rice" returned Basmati Rice 0.5274, Whole Wheat Flour 0.5182, Ground Coffee 0.5077. Embeddings generated with Workers AI and `@cf/baai/bge-m3`.

## Testing in Claude and ChatGPT

Server URL: `https://learn-mcp-step-15.laiba-imran.workers.dev/mcp`. Claude via Customize → Connectors → Add custom connector; ChatGPT via Settings → Connectors → Add custom MCP server. Signed in with own test account. Seeded org: 6 customers (`cus-001` to `cus-006`), 8 products, ~120 orders.

Prompts used:
- "List my customers and products, and give me a sales summary for this month."
- "Search the product catalog for rice and for something for breakfast."
- "Create an order for cus-002 Crescent Stores, 2 units of prod-rice, dated today."
- "Show my recent events."
- "Which company am I signed into, what role do I have, and can you show me anything from another company?"

### Claude testing

Connected Claude and tested available tools. Customer and product lists returned top 5 of each by all-time revenue. December 2026 revenue shown was 2,500. Semantic product search returned Basmati Rice for rice search, plus breakfast-related products (Brown Sugar, Whole Wheat Flour, Ground Coffee, Black Tea). Created order for Crescent Stores: customer `cus-002`, product `prod-rice`, quantity 2, total 500.00, order ID `ord-af627145-52a5-4b70-8bb5-da0c059b2b9a`. Order form confirmed. `list_recent_events` returned two events: Crescent Stores 500.00, Amina Traders 2,500.00. Tenant-isolation check: signed into `laiba's company` as admin; no other company's data. Client limitation: Claude did not support Events extension in this test, so used `list_recent_events`.

### ChatGPT testing

Connected ChatGPT and tested server. "Show my recent events" returned two published `order.created` events: Crescent Stores Rs. 500.00, Amina Traders Rs. 2,500.00; combined order value Rs. 3,000. Semantic search for rice returned 8 results, Basmati Rice (`prod-rice`) best match at Rs. 250. Created order for cus-002: order ID `ord-8726ed3c-0ff7-45ed-983a-04ed0f88b64d`, customer Crescent Stores, product Basmati Rice, quantity 2, total Rs. 500.00. Asked to show recent events again: three published events, combined order value Rs. 3,500; latest Crescent Stores event Rs. 500.00. Client limitation: ChatGPT supported webhook delivery for Events, but native webhook subscription not tested; read events using `list_recent_events` fallback.

## Problems faced and how fixed

1. Data seeded under wrong tenant: initially seeded using organisation slug instead of actual organisation ID, so reports/events not showing expected data. Corrected seeding using real organisation ID `JcX6ZIAJOjYkLIVJieGGJf0i4X512TvY`; removed 757 rows inserted under incorrect slug-based tenant. After reseeding, target tenant had 6 customers, 8 products, 120 orders, 124 order items.
2. Product search returning no matches: `find_products` depends on product embeddings in `description_embedding`. Initially no embeddings in Neon branch, so search returned no matches. Backfilled embeddings using Workers AI and `@cf/baai/bge-m3`: 8 products in `demo-stockroom` and 8 in real organisation. Semantic product search then returned results, including Basmati Rice for rice search.
3. Client support not same in both apps: clients did not provide same Events functionality; used `list_recent_events` fallback to check events in both Claude and ChatGPT.

## My involvement and AI assistance

Used AI assistance during this step, especially for writing and understanding implementation. Outbox table and migration, Queue producer and consumer, event emitters, monthly threshold state, webhook URL validation, fallback tool and tenant-scoped delivery checks developed with AI assistance. My practical work: created D1 `learn-mcp-step-15-auth`; applied migrations `0001`–`0003`; set Worker secret; created Queue and DLQ; created Hyperdrive config with caching disabled; seeded organisation using real ID; removed incorrectly seeded slug-based tenant rows; backfilled product embeddings; deployed Worker; connected and tested server in Claude and ChatGPT; captured screenshots. Reviewed results and used problems encountered to understand why data and product search were not working initially.

Screenshots saved as `claude.png`, `claude2.png`, `chatgpt.png`, `chatgpt2.png`, `chatgpt3.png`.

## Reflection

### What I learned

Before this step, mostly understood idea of calling a tool and getting a response. In this step, learned how server can also produce events when something happens, such as an order being created. Learned why outbox pattern is useful: event saved with original database change, Queue handles publishing separately, so order operation does not have to wait for event delivery. Learned why events need unique IDs and why tenant checks important: event should reach correct company's subscribers, not another company's users.

### What was difficult

Biggest problem was getting correct data to appear. First seeded data using organisation slug instead of actual organisation ID, causing reports and events empty. After fixing tenant ID, still had problem with product search: products did not have embeddings, so semantic search had nothing to compare against. Had to correct data seeding and backfill embeddings before search worked. Another challenge was testing Events functionality in different clients because support not identical; used fallback tool.

### What I want to understand better

Want to understand transactional outbox and Queue implementation in more depth, especially retries and duplicate delivery. Also want to learn more about how MCP clients will support native Events and webhook subscriptions in future versions.

## Practice questions

1. What problem does the transactional outbox pattern solve?
2. Why is the event written in the same transaction as the order?
3. What is the purpose of the Queue and DLQ?
4. Why does each event need a unique ID?
5. How does tenant isolation protect event subscriptions?
6. Why is `list_recent_events` useful when a client does not support the Events extension?
7. Why should event payloads avoid including unnecessary personal data?

## Project defence

**Defence video:** [MY INPUT REQUIRED — record up to 5 minutes (it works, one tool end to end, one tenant-isolation decision, one change you made) and paste the link here]
