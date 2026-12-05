https://learn-mcp-step-08.laiba-imran.workers.dev/mcp

## What Step 08 adds

Step 08 builds on the Step 07 multi-tenant server. The new piece is search by meaning: pgvector on the same Neon database, under the same row-level security, with bge-m3 embeddings from Workers AI. Instead of matching exact words, the server embeds policy passages and product descriptions, then finds the nearest passages to a question by cosine distance. Every answer cites the document and line it came from, and the search abstains below a 0.65 similarity threshold instead of returning the closest wrong passage.

Three new tools were added: search_sales_policy (read-only, returns up to 3 passages with citations or abstained: true), find_products (read-only, semantic product search by description), and add_policy_document (admin-only, replaces a document's passages transactionally).

## Database and tenancy

- Migration 0008 enables pgvector and adds policy_documents and policy_passages (org_id, document_id, line, content, embedding vector(1024)), plus a description and description_embedding column on products. Forced RLS on both new tables, same policy as Step 06. Migration 0009 adds HNSW indexes on both embedding columns.
- Three Neon branches reused from Step 07 (dev, shared/production, enterprise). No new branch created. Migrations applied to all three. 16/16 product description embeddings and 2 policy documents with 12 passages (6 per company) on each branch.
- The connector role has SELECT/INSERT/UPDATE/DELETE on the new tables plus USAGE on the vector type. The Worker reaches Neon only through Hyperdrive.
- Cross-tenant isolation verified: a test proves one company's search never returns another company's passage. The connector role has no BYPASSRLS.

## Embedding model

- Model: @cf/baai/bge-m3 on Workers AI, 1024 dimensions. Every vector is validated to have exactly 1024 numbers; the helper throws if not.
- The same model embeds both passages and questions. A different model on either side would produce incomparable vectors.
- A deterministic test embedder (selected by __TEST_EMBEDDER__ in vitest) keeps unit tests and CI offline. Real embeddings use WORKERS_AI_API_TOKEN against the Cloudflare AI API.

## Retrieval evaluation

Command: npm run eval:retrieval (real mode, Workers AI)

```
A1: HIT (top=1)
A2: HIT (top=1)
A3: HIT (top=1)
A4: HIT (top=1)
A5: HIT (top=1)
A6: ABSTAIN OK (top=0)
B1: HIT (top=1)
B2: HIT (top=1)
B3: HIT (top=1)
B4: HIT (top=1)
B5: HIT (top=1)
B6: ABSTAIN OK (top=0)

Found in top-3: 10/10 (100.0%)
Abstentions correct: 2/2 (100.0%)
Mode: real (Workers AI)
Threshold: 0.65
```

12 questions total, 6 per company (5 answerable, 1 off-topic). CI runs the same eval with the deterministic embedder and fails if either number drops.

## HNSW and EXPLAIN

- At the current table size (12 passages), EXPLAIN shows a Seq Scan with Sort. The HNSW index (policy_passages_embedding_hnsw) exists but is not used. A sequential scan is exact and fast at this scale (sub-millisecond).
- HNSW becomes worth it once a table holds thousands of passages per tenant, trading exactness for speed.
- Storage estimate: 1024 floats at 4 bytes = ~4 KB per passage plus ~100 bytes row overhead, roughly 4.1 KB/passage. 1,000 passages would be ~4.1 MB plus ~1.5x index overhead, roughly 6 MB total.
- Workers AI cost estimate: bge-m3 free allowance is 10,000 neurons/day. Each passage and each question costs roughly 1 embedding. Beyond the free allowance, Workers AI charges per 1,000 neurons. These are estimates from the pricing page, not measured.

## Testing evidence

Manual testing was done in both Claude and ChatGPT using the deployed Worker (https://learn-mcp-step-08.laiba-imran.workers.dev/mcp) with two test accounts:

- testa@step08.test (Company A, "demo-stockroom", shared tier)
- testb@step08.test (Company B, enterprise tier)

Claude (claude.png):
- "What is our return policy for defective items?" returned a cited passage: "opened items may be returned only if they are defective (Sales Policy, demo-stockroom, line 5)".
- "What is the company's policy on cryptocurrency payments?" abstained (no matching passage).
- "Find products related to office supplies under $50" returned 8 grocery products with low similarity scores (0.38-0.51), correctly noting none are office supplies.

ChatGPT (chatgpt.png):
- "What is our return policy for defective items?" returned 1 passage (similarity 0.69, threshold 0.65).
- "What is the company's policy on cryptocurrency payments?" abstained (0 passages).
- "Find products related to office supplies under $50" returned 0 products (Company B has no office supplies).

Tenant isolation confirmed: Company A and Company B returned different results for the same questions, proving data stays scoped per company.

Automated checks:
- npm run typecheck: exit 0
- npm test: 12 files, 78 tests passed, exit 0
- npm run eval:retrieval: 10/10 found, 2/2 abstain, exit 0
- npm run verify:tools: 54/54 passed after fixing the connector check to supply a dummy vector for the new semantic-search statements
- npm run verify:rls: 116/116 passed (exit 0)

## Known limitations

- verify:rls now passes 116/116 (exit 0). Earlier reports of 10 failures on legacy tables were caused by env-var loading issues in the script invocation, not actual RLS defects. Step 08's migration does not touch those tables or their RLS. The new Step 08 tables (policy_documents, policy_passages) have forced RLS verified directly against the database (rowsecurity=true, forcerowsecurity=true, tenant_isolation policy with USING and WITH CHECK on current_setting('app.tenant_id', true)).
- No hybrid search (search by words alongside meaning). The eval question set does not include product-code questions, so hybrid search was not added per the README guidance.
- The deployed Worker uses the AI binding for embeddings at runtime; the embed script (npm run embed) runs locally with WORKERS_AI_API_TOKEN.

## Practice

Practice: 1 A, 2 D, 3 B, 4 C, 5 B, 6 A, 7 D, 8 B, 9 C, 10 D



## My Involvement and AI Assistance

The implementation code for pgvector migration, embedding helpers, search tools, and the retrieval evaluation script was written with AI assistance. I used AI to understand how pgvector, HNSW indexes, and cosine distance work.

I personally applied migrations to all three Neon branches, ran the embedding script with Workers AI, and ran the retrieval evaluation. The eval returned 10/10 found and 2/2 abstain.

I tested search in both Claude and ChatGPT using two test accounts (Company A on shared tier, Company B on enterprise tier). I verified that results were scoped per company and that abstention worked for off-topic questions.

During verification, I found that `verify:tools` initially failed because the connector check did not supply a dummy vector for the new semantic-search statements. I fixed the check and re-ran to get 54/54 passed.

The five-minute project defence video is still pending.

### Reflection

- **What I learned:** How semantic search uses embeddings and cosine distance to find relevant passages, and how tenant isolation applies to vector search too.
- **What was difficult:** Understanding why HNSW indexes aren't used at small scale and debugging the verify:tools connector check for new statements.
- **What I want to learn next:** I want to understand hybrid search (combining keyword and semantic) and how to optimize embedding costs at scale.