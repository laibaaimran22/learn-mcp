-- Step 08: HNSW indexes for nearest-neighbour search.
-- Additive only; safe to apply on top of 0008.

CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw
  ON public.policy_passages
  USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw
  ON public.products
  USING hnsw (description_embedding vector_cosine_ops);
