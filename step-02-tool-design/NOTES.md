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

Result: 3 tests passed (3/3), 0 failed, exit 0 (Vitest v5.1.2, 8.33s). Typecheck (`npm run typecheck`) also passed with 0 errors.
    npm run deploy

KV namespace: `npx wrangler kv namespace create NOTES`, then put the id in `wrangler.jsonc`.

## What I saw in Claude and ChatGPT

**Claude:**
- Save a note: selected the save-note tool. Category: `call`.
- Add a follow-up note: selected the follow-up tool. Category: `follow-up`.
- Show me only my follow-up notes: selected the tool to retrieve follow-up notes and returned the saved follow-up.
- Show me the full note about the call with Ali: selected the note-retrieval tool and returned the full call note. Category shown: `call`.
- Delete the note about the call with Ali: selected the delete-note tool and deleted the call note. The follow-up note remained saved.

**ChatGPT:**
Used the `@Stockroom Step 02` connector to interact with the notes tools directly. It saved the note as a follow-up, and the notes list showed two follow-up notes: (1) Send price list to Ali, Karachi Foods, (2) Call with Ali, Karachi Foods. ChatGPT classified the call note as `follow-up`, unlike Claude, which classified it as `call`.

**Delete confirmation:** No confirmation prompt was shown.

- Free ChatGPT first used its own memory when my connector was off; I had to call the server with @Stockroom Step 02.

## My Involvement and AI Assistance

I created the NOTES KV namespace by running the Wrangler command in my terminal. I also updated the project configuration with the namespace ID.

The tool names, descriptions and schemas were written with AI assistance. I copied the generated implementation into `index.ts`. I then personally ran the typecheck, automated tests and MCP Inspector to verify the implementation.

For client testing, I used five test prompts provided by AI in Claude and two prompts in ChatGPT. I copied the prompts into the respective clients and shared the results for analysis.

During testing, screenshots showed that ChatGPT used its own memory when the connector was not active. AI helped me identify this behaviour and understand why I needed to explicitly call my Stockroom connector. AI also helped interpret a tool-selection observation from the screenshots.

### Reflection

- **What I learned:** How tool names, descriptions and schemas are used in an MCP server, and how to test tools through clients and Inspector.
- **What was difficult:** Understanding some client behaviours and distinguishing between a response from ChatGPT's own memory and a response from my MCP connector.
- **What I want to learn next:** I want to understand how tool descriptions and schemas influence tool selection, and how structured content is returned to clients.