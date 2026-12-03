Live MCP URL: https://learn-mcp-step-05.laiba-imran.workers.dev/mcp

# Step 05 notes

## Normalization walkthrough

### Starting point: the staging sales spreadsheet

`staging.flat_sales` preserves the imported shape: 120 rows across 2025, normally one source row per order line, with customer and product descriptions repeated on each row. Product, category, price, and quantity values are stored as pipe-separated cells; four sample rows deliberately bundle two order lines in one row. The staging data is clearly separated from the application tables and keeps the messy source available for comparison.

### First normal form (1NF)

**Rule:** each cell holds one atomic value, with no repeating groups. The staging columns `product_ids`, `product_names`, `category_ids`, `category_names`, `unit_prices`, and `quantities` contain pipe-separated values; the four bundled rows make those columns visibly non-atomic.

`0002_first_normal_form.sql` expands each product group into its own row in `staging.flat_sales_1nf`. Each row has one product, category, unit price, and quantity; `(org_id, source_order_id, line_number)` identifies each order line. Customer and product descriptions still repeat across rows, so this is an atomic staging table, not the finished design.

### Second normal form (2NF)

**Rule:** a 1NF table's non-key facts must depend on the whole composite key, not just part of it. In `staging.flat_sales_1nf`, the key is `(org_id, source_order_id, line_number)`, but `order_date`, `customer_id`, `customer_name`, `customer_email`, and `customer_city` depend on `(org_id, source_order_id)` without `line_number`. Those order-level columns are partial dependencies.

`0003_second_normal_form.sql` moves those columns into `normalization_2nf.orders_2nf`, product descriptions into `products_2nf`, and line-specific product, quantity, and sale price into `order_items_2nf`. The remaining order-item facts depend on the complete line key.

### Third normal form (3NF)

**Rule:** a 2NF table's non-key facts must not depend on another non-key fact. In `normalization_2nf.orders_2nf`, `customer_name`, `customer_email`, and `customer_city` depend on the non-key `customer_id`. In `products_2nf`, `category_name` depends on the non-key `category_id`.

`0004_third_normal_form.sql` moves customer details to `public.customers` and category names to `public.categories`; `public.products` references categories, while `public.orders` and `public.order_items` hold transactional facts. Every business table includes `org_id` in its primary and foreign keys, so a relationship cannot point across companies. `order_items.unit_price` records the price actually charged; it is intentionally distinct from the product's current `catalog_price`.

The design avoids common update anomalies: a customer's email or city is stored once per company, a category name is stored once per company, and deleting an order line does not delete the product or customer. Foreign keys prevent orphaned order lines and products.

## Authentication and tenant scope

Better Auth keeps sign-in, OAuth clients, sessions, organizations, and memberships in D1; Neon is only the business-data store. The Worker verifies the access token, resolves its user and organization, and checks current membership in D1 for each MCP request. Business tools do not accept an organization ID or SQL from the model: they bind the verified organization ID to fixed, parameterized queries.

## ER diagram

```mermaid
erDiagram
  CUSTOMERS {
    text org_id PK
    text customer_id PK
    text name
    text email UK
    text city
  }
  CATEGORIES {
    text org_id PK
    text category_id PK
    text name UK
  }
  PRODUCTS {
    text org_id PK
    text product_id PK
    text category_id FK
    text name
    numeric catalog_price
  }
  ORDERS {
    text org_id PK
    text order_id PK
    text customer_id FK
    date order_date
  }
  ORDER_ITEMS {
    text org_id PK
    text order_id PK, FK
    int line_number PK
    text product_id FK
    int quantity
    numeric unit_price
  }
  CUSTOMERS ||--o{ ORDERS : places
  CATEGORIES ||--o{ PRODUCTS : groups
  ORDERS ||--|{ ORDER_ITEMS : contains
  PRODUCTS ||--o{ ORDER_ITEMS : appears_in
```

## Seed data

The demo company is `demo-stockroom`. After migrations are applied to the intended Neon database, copy its sample records to the signed-in company's organization ID with `npm run db:seed -- <org-id>`. The script copies the staging, intermediate, and final rows in one transaction and skips existing keys, so rerunning it is safe. That gives `compare_designs` the same company's raw staging rows and normalized rows to compare.

## Running the project

From this folder, run `npm install`. Copy `.dev.vars.example` to `.dev.vars`, replace its placeholders with local development credentials for the Step 05 Neon branch, and keep `.dev.vars` out of git. Apply the numbered Neon migrations with `npm run db:migrate`; after signing in and selecting a company, optionally copy the demo rows with `npm run db:seed -- <org-id>`. Start the Worker with `npm run dev`, run checks with `npm test` and `npm run typecheck`, and deploy with `npm run deploy`.

## Verification

- `npm test`: 21 tests passed, including payload checks for all three sales tools.
- `compare_designs(monthly_revenue)` returned 12 monthly records for both the flat and normalized 3NF designs. The results matched (`resultsMatch: true`). Both designs produced identical monthly revenue, while the normalized design provides better data organization, reduces repeated customer and category information, and enforces relationships through foreign keys.
- `npm run typecheck`: passed.
- The project owner confirmed live Claude MCP connection and OAuth verification on 2026-12-03.
- Before submission, add the required `claude.png` and `chatgpt.png` screenshots to this folder, cropped to exclude private information.

## Reflection

- Which repeated fields in the staging rows caused the most risk of inconsistent updates?
- Why is a sale-time `unit_price` stored on `order_items` even though `products` has a `catalog_price`?
- How do the composite `(org_id, ...)` keys prevent a row from one company being related to another company's row?
- Compare the fixed business-question results from the 1NF and 3NF designs. If they differ, inspect the source rows and explain the cause.

### Reflection answers

1. **What did you learn?**  
   I learned how to take sales data from a flat table through 1NF, 2NF, and 3NF. Separating customers, products, orders, and order items made the data easier to organize and helped protect the links between records. I also worked with Neon Postgres, migrations, tenant-scoped data, and MCP tools.

2. **What was hard, and how did you overcome it?**  
   OAuth was hard to get working, and at first the MCP tools showed summaries instead of their data. I traced the authorization flow, fixed the tool responses, and added tests for the payloads. I then tested the server in Claude and ChatGPT and checked the schema, monthly revenue, top products, and the flat-versus-normalized comparison.

3. **What will you explore next through self-study?**  
   I want to learn more about PostgreSQL indexes and query plans so I can understand how to keep queries useful as a database grows.
