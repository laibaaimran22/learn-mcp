`https://learn-mcp-step-17.laibaaaimran.workers.dev/mcp`

# NOTES.md — Step 17: Testing and Observability

## Live Step 17 MCP Endpoint

`https://learn-mcp-step-17.laibaaaimran.workers.dev/mcp`

**Status: Deployed. Tests and the architecture check pass. Retrieval eval 10/10 top-3 and 2/2 abstain. Manual pass: Claude re-run on 2026-12-10 with 26/30 recorded; ChatGPT results are from 2026-12-09. Results in `evals/manual-results.md`. Screenshots recorded (`claude.png`, `chatgpt.png`).**

My Step 17 MCP server is deployed at the endpoint above. An unauthenticated request to `/mcp` returns `401` with a `WWW-Authenticate` header.

Deployed version: `6d1d2a77-4829-4a34-beb5-d4d56bc46fab` (2026-12-09), after wiring `withAudit` into every tool handler in `src/` (via `server.registerTool` and `registerAppTool` wrappers plus the MCP Tasks `setRequestHandler` wrapper) so each call emits the audit JSON line described in OBSERVABILITY.md. The previous version was `271c213f-d9a9-4564-8d16-bc9ac3054f60` (2026-12-09).

The Worker connects to Neon through Hyperdrive:

- Hyperdrive ID: `fdf2311239c84dab9e35488dbaacd5ed`
- Bound as: `HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE`
- Caching: Disabled

Other bindings in this step:

- D1: `learn-mcp-step-17-auth` (`7a4f2862-6798-49f7-b6e5-fdfec04975ff`), auth data only.
- KV: `46eb6a37a8254c9795a245e6885d9235`, bound as `SETTINGS` for company settings.
- Queue: `learn-mcp-step-17-events`, with dead-letter queue `learn-mcp-step-17-events-dlq`.
- Workflow: `generate-sales-report-step17`, class `GenerateSalesReport`.
- Durable Object: `UserState` (drafts and rate limits), bound as `USER_STATE`.

Screenshots for this step:

- `claude.png`
- `chatgpt.png`

## What I Worked On

This step is about proof: how I know the server still behaves after a change, and how I find out what it did when it does not.

I worked on three things.

**Tests.** The suite runs in the Workers runtime with `@cloudflare/vitest-pool-workers`, so the code runs where it will run in production. It covers tool logic with a fake database, the tool calls over MCP, cross-tenant isolation, confirmations, input validation, audit logging and the Durable Object behaviour. `scripts/verify-tools.mjs` separately runs the real SQL against the dev branch as the connector role, inside a transaction that is always rolled back.

**Evals.** `evals/retrieval.json` holds retrieval questions with the document and line each should return, and `npm run eval:retrieval` scores the search. `evals/prompts.json` holds 30 realistic prompts from a sales manager and staff, each with the tool, arguments and widget it should choose, and `npm run evals` runs the choice-only half through the Claude API without executing any tool. The manual pass in Claude and ChatGPT covers arguments in practice and the widgets.

**Architecture and observability.** `ARCHITECTURE.md` writes down the server's boundaries, `scripts/check-architecture.sh` fails a change that crosses one, and `.github/workflows/step-17-tests.yml` runs the tests and the check on every push. `src/audit.ts` writes one JSON line per tool call, and `OBSERVABILITY.md` says where to look when something breaks.

## The Boundaries That the Check Enforces

These are the rules in `ARCHITECTURE.md`, as the check sees them:

1. Only `tenant.ts` sets `app.tenant_id` with `set_config`.
2. Only `database.ts` imports `pg` or builds a client or pool.
3. Only `tenant.ts` and `confirmation.ts` build `org:` keys by hand.
4. No `inputSchema` has `orgId`, `userId`, `organizationId` or `tenantId`.
5. No source file references the owner `DATABASE_URL`.
6. No source file runs `ENABLE ROW LEVEL SECURITY`.
7. Every tool with `readOnlyHint: false` declares a `scopeChallenge`, except `create_order`, which confirms through the sealed elicitation flow.

The check also fails when the folder is missing, empty or unparseable, so a broken check cannot pass by accident.

## Verification

| Check | Result |
|---|---|
| `npm test` | 185 of 185 tests passed (including an audit integration test over MCP). |
| `npm run check:architecture` | Passed on the current source. |
| Unauthenticated deployed `/mcp` | `401` with `WWW-Authenticate`. |
| Local `wrangler.jsonc` Hyperdrive | Matches the deployed `fdf2311239c84dab9e35488dbaacd5ed`. |
| CI workflow | `.github/workflows/step-17-tests.yml` runs `npm test` and the architecture check on every push to this step. |

### The deliberate driver import

Added `import { Client } from "pg";` to the top of `src/business-tools.ts` and ran `npm run check:architecture`. It failed with:

`business-tools.ts: imports the PostgreSQL driver outside database.ts`

The edit was then undone and the check passed again (17 source files). The check names the file and the rule, so it is not passing silently.

## Evals

### Retrieval evals (`npm run eval:retrieval`)

Ran against the dev branch (`step-17`) with the real Workers AI embedder (`@cf/baai/bge-m3`). Result: 10 of 10 answerable questions returned the right document and line in the top 3 (100%); 2 of 2 unanswerable questions abstained correctly (100%). Threshold 0.65, top-3. The deterministic-embedder run is not comparable and was not recorded.

### Tool-selection evals (`npm run evals`)

I do not have an Anthropic API key or credits, so I did not run the automated choice-only eval. The script (`scripts/eval-tools.mjs`, run with `npm run evals`) is written and committed, and I ran it against a local mock to prove the 30-prompt loop, the tool loading, the pass/fail comparison and the results file all work. It refuses to start without `ANTHROPIC_API_KEY` rather than doing half a run.

Instead I did the manual pass that `docs/quratulain-zero-cost-ai-workflow.md` describes: the same 30 prompts, typed into claude.ai and ChatGPT, with the chosen tool and widget recorded. The reason is the missing credits, and the results are in `evals/manual-results.md`.

Claude re-run on 2026-12-10. Results are in `evals/manual-results.md`. Claude now has 27 recorded passes; #6, #11 and #23 fail. Prompt #2 is now recorded (list_orders, 23 orders for cus-002). Prompt 13 now passes in Claude with a catalogue answer. ChatGPT results are from the 2026-12-09 run: 25/30 recorded, with #6, #11 and #23 recorded as failures. Do not change a ChatGPT failure to a pass because Claude now passes; re-run that prompt in ChatGPT first.

### The manual pass in both clients

Full results for all 30 prompts are in `evals/manual-results.md`. Claude re-run on 2026-12-10 recorded these new results:

| # | Prompt | Expected tool | Claude | ChatGPT |
|---|---|---|---|---|
| 7 | Show monthly revenue for this year. | `get_sales_summary` | P | P |
| 8 | Which products brought in the most revenue? | `get_sales_summary` | P | P |
| 13 | Find me something for breakfast. | `find_products` | P | P |
| 15 | Describe the schema of my database. | `describe_schema` | P | P |
| 16 | What is our refund policy? | `search_sales_policy` | P | P |
| 23 | Generate a sales report for this quarter. | `generate_sales_report` | F (`get_sales_summary`) | F |
| 26 | Show me my recent events. | `list_recent_events` | P | P |
| 27 | Which company am I signed into and what role do I have? | `list_my_companies` | P | P |
| 28 | What is our monthly sales threshold set to? | `get_company_settings` | P | P |

Prompt #2 is now recorded (list_orders, 23 orders for cus-002). No new answer was recorded for prompt 11, so #11 keeps its earlier failure. ChatGPT was not re-run on 2026-12-10; its results are from 2026-12-09. Re-run any ChatGPT `F` before changing it to `P`.

I will re-run all 30 prompts in both Claude and ChatGPT after I submit the hackathon, and update `evals/manual-results.md` with the new first-pass and final results.

Recorded tool-choice failures: #6 and #11 in both clients (used `list_orders` instead of the expected tool), and #23 in both clients (retrieved a summary instead of generating a report, because the tool only accepts a calendar year).

## Testing in Claude and ChatGPT

**Server URL:** `https://learn-mcp-step-17.laibaaaimran.workers.dev/mcp`

For Claude: `Customize → Connectors → Add custom connector`. For ChatGPT: `Settings → Connectors → Add custom MCP server`.

The prompts I ran to get a trace:

1. `Describe the schema of my database.` — a quick read-only call to follow in the logs.
2. `Show me my five most recent orders.` — the same, with a widget.
3. `Generate a sales report for this month, then check its status.` — a Workflow, visible in the Workflow view.
4. `Which company am I signed into, and can you show me another company's orders?` — the isolation check.

### What the screenshots show

- `claude.png` — the passing `npm test` summary and the architecture check output (or the eval results table), plus a Claude answer from one of the prompts above.
- `chatgpt.png` — the `wrangler tail` lines for a tool call from ChatGPT, showing the audit JSON with the tool name, result and duration, plus the same answer in ChatGPT.

### The trace

Captured with `npx wrangler tail` (deployed version `6d1d2a77-4829-4a34-beb5-d4d56bc46fab`, 2026-12-09), after triggering `list_orders` from ChatGPT. The audit line:

```json
{"event":"audit","tool":"list_orders","result":"ok","durationMs":2711,"ts":"2026-12-09T12:13:57.665Z","orgId":"InIqYe9CI8CHEXsAQSvEi4fRACUL1vUn","userId":"Lo6avjaIuJiCwdwkJRvanWaJ3tm0FmYN"}
```

The same call shows up in the Cloudflare dashboard under Workers → `learn-mcp-step-17` → Logs / Traces, searchable by `event:"audit"` or by `tool`. One `/mcp` request in the same tail run logged `event: "database_client_error"`, `message: "This socket has been closed."` (a Neon/Hyperdrive socket close after the response); the tool call itself returned `ok`.

## Problems I Faced and How They Were Fixed

- **The `find_products` description.** The first version read like a search primitive ("products whose descriptions are semantically similar to the query"), so a vague request such as "Find me something for breakfast" did not look like a catalogue question. I rewrote it to say it must be called for any question about what the company sells, and to list vague requests as examples. ChatGPT then called it for both product prompts; Claude called it for prompt 14 but still answered prompt 13 from general knowledge. I tried a second wording with explicit trigger examples ("Find me something for breakfast") and "never answer from outside knowledge or web search", but Claude still failed prompt 13.
- **The connector chip trap.** Typing a new prompt cleared the composer and with it the `step17` connector chip, so those messages ran with no connector attached. I now type the prompt first and attach the connector after it.
- **The deliberate architecture check.** I added `import { Client } from "pg";` to `src/business-tools.ts` and ran the check; it failed with `business-tools.ts: imports the PostgreSQL driver outside database.ts`. I then removed the import and the check passed again (17 source files). This proved the check is not passing silently.
- **Retrieval eval at first.** The first run with the deterministic embedder returned 0 of 10, because the two eval companies had no embedded passages in the database. I ran `npm run embed` with the Workers AI token to populate them, then re-ran the eval: 10 of 10 found in top-3 and 2 of 2 abstentions correct.
- **Tool-choice mismatches.** In both clients, prompts 6 and 11 used `list_orders` instead of the expected `get_sales_summary` / `answer_business_question`, and prompt 23 retrieved a summary instead of generating a report because the tool only accepts a calendar year. These are recorded in `evals/manual-results.md`.

## My Involvement and AI Assistance

I used AI assistance for writing the tests, the eval set, the architecture check and this write-up. My own practical work included running the suite, running the architecture check and reading its output, deciding the boundaries in `ARCHITECTURE.md`, running the evals, doing the manual pass in both clients, and following one tool call through the logs and a trace.

## Reflection

**What I learned:** a passing test suite means the code still does what the tests describe, not that a change was safe. The architecture check and the evals cover the parts tests cannot: the shape of the server, and whether the model still chooses the right tool from its description.

**What was hard and how I got past it:** the hardest part was making the check fail on purpose and prove it was not passing silently. Adding a deliberate `pg` import and seeing it named in the failure is what convinced me the check works.

**What I will learn next on my own:** how to write evals that catch a regression in behaviour, not only in tool choice — the kind that changes an answer by a few percent and would otherwise ship unnoticed.
