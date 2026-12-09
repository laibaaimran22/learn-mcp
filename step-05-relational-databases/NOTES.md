Live MCP URL: https://learn-mcp-step-05.laiba-imran.workers.dev/mcp

# Step 05 notes

## Normalization walkthrough

`staging.flat_sales` holds 120 rows for 2025, one source row per order line, with customer and product details repeated. Four rows bundle two order lines in pipe-separated cells.

- **1NF** (`0002_first_normal_form.sql`): expands bundled cells into one row per product in `staging.flat_sales_1nf`, keyed by `(org_id, source_order_id, line_number)`. Customer and product descriptions still repeat.
- **2NF** (`0003_second_normal_form.sql`): moves order-level columns (`order_date`, `customer_*`) to `normalization_2nf.orders_2nf`, product descriptions to `products_2nf`, and line-specific facts to `order_items_2nf`. Removes partial dependencies on `(org_id, source_order_id)`.
- **3NF** (`0004_third_normal_form.sql`): moves customer details to `public.customers` and category names to `public.categories`; `public.products` references categories, while `public.orders` and `public.order_items` hold transactional facts. Every business table carries `org_id` in its primary and foreign keys, so relationships cannot cross companies. `order_items.unit_price` is the price actually charged, deliberately distinct from `products.catalog_price`.

The design avoids update anomalies: customer email/city and category name are stored once per company, and deleting an order line does not delete the product or customer. Foreign keys prevent orphaned rows.

## Authentication and tenant scope

Better Auth keeps sign-in, OAuth clients, sessions, organizations and memberships in D1; Neon stores only business data. The Worker verifies the access token, resolves user and organization, and checks current membership in D1 on each MCP request. Business tools take no organization ID or SQL from the model: they bind the verified organization ID to fixed, parameterized queries.

## ER diagram

```mermaid
erDiagram
  CUSTOMERS { text org_id PK  text customer_id PK  text name  text email UK  text city }
  CATEGORIES { text org_id PK  text category_id PK  text name UK }
  PRODUCTS { text org_id PK  text product_id PK  text category_id FK  text name  numeric catalog_price }
  ORDERS { text org_id PK  text order_id PK  text customer_id FK  date order_date }
  ORDER_ITEMS { text org_id PK  text order_id PK,FK  int line_number PK  text product_id FK  int quantity  numeric unit_price }
  CUSTOMERS ||--o{ ORDERS : places
  CATEGORIES ||--o{ PRODUCTS : groups
  ORDERS ||--|{ ORDER_ITEMS : contains
  PRODUCTS ||--o{ ORDER_ITEMS : appears_in
```

## Seed data

Demo company is `demo-stockroom`. After migrations, copy its sample records to the signed-in company's organization ID with `npm run db:seed -- <org-id>`. The script copies staging, intermediate and final rows in one transaction and skips existing keys, so rerunning is safe. This gives `compare_designs` the same company's raw staging rows and normalized rows to compare.

## Running the project

From this folder: `npm install`. Copy `.dev.vars.example` to `.dev.vars`, fill local Neon credentials, keep `.dev.vars` out of git. Apply migrations with `npm run db:migrate`; after sign-in, optionally seed with `npm run db:seed -- <org-id>`. Start with `npm run dev`, check with `npm test` and `npm run typecheck`, deploy with `npm run deploy`.

## Verification

- `npm test`: 21 tests passed, including payload checks for all three sales tools.
- `compare_designs(monthly_revenue)` returned 12 monthly records for both flat and normalized 3NF designs; results matched (`resultsMatch: true`).
- `npm run typecheck`: passed.
- Live Claude MCP connection and OAuth verified on 2026-12-03.
- Screenshots are kept with their original numbered names (claude1.png, chatgpt2.png, chatgpt7.png) and are not renamed to claude.png/chatgpt.png; see Screenshots below.

## Screenshots

Numbered originals:
- `claude1.png` — Claude: schema explanation via `describe_schema` (10 tables, columns, constraints) and business questions (`monthly_revenue`, `top_products`, `compare_designs`).
- `chatgpt2.png` — ChatGPT: normalized database structure diagram and foreign-key relationships.
- `chatgpt7.png` — ChatGPT: flat-vs-normalized comparison table and MCP test report (4/4 calls passed).

## My Involvement and AI Assistance

Implementation code for database functionality and MCP tools was written with AI. I used AI to understand the database structure, normalization process and implementation requirements, and worked through the transformation from unnormalized data to 1NF, 2NF and 3NF. I explored project files, searched database scripts and checked package commands myself; terminal commands were run partly by me and partly with AI help. AI helped correct `DATABASE_URL` formatting in `.dev.vars`. Migrations applied successfully (four migrations) and seeding inserted 757 rows. I tested functionality through Claude and ChatGPT, saved screenshots, checked MCP responses and shared issues with AI when responses were summaries instead of expected information. I encountered authentication difficulties including repeated OAuth consent screens and used AI troubleshooting guidance. I personally tested and reviewed results.

## Reflection

- **What I learned:** practical exposure to relational database normalization, PostgreSQL, tenant-scoped data and database-connected MCP tools.
- **What was difficult:** understanding database relationships and resolving authentication issues, especially repeated consent screens and unexpected MCP responses.
- **What I want to learn next:** SQL queries, database design, tenant isolation and how MCP tools retrieve and present database information without depending entirely on AI-generated implementations.
