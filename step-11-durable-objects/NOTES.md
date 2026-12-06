# Step 11 — Per-User State with Durable Objects

Live `/mcp` URL: https://learn-mcp-step-11.laiba-imran.workers.dev/mcp

Screenshots: `claude.png`, `claude2.png`, `chatgpt.png`, `chatgpt2.png`, `chatgpt3.png` (draft built over several messages, submission, and the rate-limit error in Claude and ChatGPT).

## What this step adds

- A `UserState` Durable Object, one per signed-in user, bound as `USER_STATE` (SQLite-backed class, migration `v1`). The object name always comes from the verified company and user (`org:<orgId>:user:<userId>`), never from a tool argument.
- Draft-order tools: `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`. The draft survives between messages because it lives in the object; `submit_draft` writes it to Neon through the same validation and inserts as `create_order`, then clears the draft only after the order is saved.
- An idempotent submit: the order id is derived from the draft id (`ord-draft-<draftId>`), so a retry after a network error conflicts on `(org_id, order_id)` instead of creating a second order.
- A per-user limit of 20 write-tool calls per minute, checked at the start of every write tool. The error says how many seconds remain and that retrying sooner will fail.
- A 24-hour alarm that clears an untouched draft and reschedules itself when the draft changed after the alarm was set.
- `/mcp` stays stateless (`createMcpHandler`); the durable state sits behind the verified user ID, not in an MCP session.

## Files I touched in this step

- `src/user-state.ts` — the `UserState` class, `userStateStub`, `enforceWriteRateLimit`, TTL and limit constants.
- `src/business-tools.ts` — the four draft tools plus `createOrderFromDraft`, so the draft reuses the existing tenant transaction and order rules.
- `src/sql.ts` — idempotent order and order-item inserts.
- `src/index.ts` — exports `UserState` for the binding.
- `wrangler.jsonc` — `durable_objects` binding and `migrations` entry; step-11 names and resource ids.
- `test/durable/user-state.test.ts` — per-user isolation (including the same user ID in two companies), draft merge/clear, 20-per-minute limit, truly simultaneous calls, window reset, TTL alarm.
- `test/durable/draft-tools.test.ts` — tool-level tests for the four draft tools (persistence, cross-user/company isolation, submit, failed submit keeps draft, empty draft, clear, rate limit with reads unaffected).
- `test/durable/order-from-draft.test.ts` — new order, already-submitted retry, missing customer, missing product.

## How I built and tested it

I worked in my bootcamp Claude project thread and let Claude write the code; I reviewed each change before approving. Claude (and the terminal) ran the build, typecheck, the full Vitest suite (17 files, 139 tests), `verify:tools` (54/54, all rolled back), and the Wrangler dry-run. I reviewed the diff and the test output myself before committing.

I deployed to my own Cloudflare account with `npm run deploy` and set `BETTER_AUTH_SECRET` as a secret with `wrangler secret put` (the value never went into chat or a tracked file). I created the D1 auth database, the KV namespace and the Hyperdrive config (caching disabled) for this step, seeded the Neon branch with `npm run db:seed`, and ran `verify:tools` against it.

I then tested in both clients. In ChatGPT I built a draft over several messages (2 coffee, then 1 tea), viewed it, submitted it, and ran the rate-limit test: 20 writes succeeded and the 21st was rejected with `RATE_LIMITED` and "Try again in 29 seconds". In Claude I repeated the draft/submit flow successfully. Claude's rate-limit run was too slow to trigger the limit (about 4 seconds per call, so never 20 in one minute); that is a test-execution issue, not a server bug, and ChatGPT's run is the valid proof.

## Practice

Practice: 
## Reflection

- What I learned: Durable Objects give one strongly consistent object per key, which is exactly what a draft order and a per-user counter need, and they sit behind a stateless `/mcp` handler instead of becoming an MCP session. Idempotent submits (draft id -> order id) and row-level security together keep a retry from creating a duplicate order.
- What was hard and how I got past it: getting the rate-limit test to actually trigger the limit, because slow sequential calls never hit 20 in a minute; I used a faster run in ChatGPT and a unit test with truly simultaneous calls to prove it. I also had to collapse a duplicate KV binding and point the inherited enterprise Hyperdrive binding at the shared config, since no enterprise tenant exists in this step.
- What I will learn next on my own: how to move the same draft-and-limit pattern into a Queue consumer in step 12, and when an alarm is the wrong tool compared to a cron trigger.