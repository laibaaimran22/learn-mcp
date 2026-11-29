Live MCP URL: https://learn-mcp-step-02.laiba-imran.workers.dev/mcp

# Step 02 Notes: Designing Good Tools

I turned the Step 01 server into a notes toolset: `list_notes`, `get_note`,
`create_note` and `delete_note`. Notes are stored in Workers KV (binding `NOTES`),
not in the Worker's memory, because a deployed Worker can run many copies and
memory does not survive between calls.

## Design choices
- Each tool has a name and a description that says when to use it.
- `category` is an enum (call, meeting, follow-up, general); titles and bodies
  have length limits, so bad input fails early.
- Every tool returns text plus structured content.
- `list_notes` and `get_note` are marked `readOnlyHint`; `delete_note` is marked
  `destructiveHint`.
- When a note is not found, the error tells the model to call `list_notes`.
- `src/bad-tool.ts` and `COMPARISON.md` compare a badly designed tool with a good one.

## Run, test, deploy
    npm install
    npm run typecheck
    npm test        # 3 tests
    npm run dev
    npm run deploy

KV namespace: `npx wrangler kv namespace create NOTES`, then put the id in `wrangler.jsonc`.

## What I saw in Claude and ChatGPT
- Claude: [what tools it chose for my 5 prompts, and its category choices]
- ChatGPT: [what it did; it chose category follow-up for a call note]
- Delete confirmation: [write only what you actually saw, or "none shown"]
- Free ChatGPT first used its own memory when my connector was off; I had to call the server with @Stockroom Step 02.