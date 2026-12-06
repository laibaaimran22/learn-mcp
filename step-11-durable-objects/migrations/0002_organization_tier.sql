-- Step 07: the verified tenant tier.
--
-- The tier is read from this row when an MCP request is authorized and decides
-- which Hyperdrive binding the request may use. It is never accepted from a
-- tool argument or from the access token body, so a client cannot promote
-- itself to the enterprise database.
--
-- Existing companies stay on the shared database; moving one is a deliberate
-- UPDATE by an operator after its Neon branch exists.
ALTER TABLE "organization" ADD COLUMN "tier" text NOT NULL DEFAULT 'shared';
