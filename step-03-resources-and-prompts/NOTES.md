Live MCP URL: https://learn-mcp-step-03.laiba-imran.workers.dev/mcp

# Step 03 Notes: Resources and Prompts

The Step 02 notes server now also publishes each note as a resource
(`note://{id}`, a resource template) and offers one prompt, `summarize_notes`
(optional `category` argument). The notes tools stay, so the same data is
reachable as tools, resources and a prompt.

## Tool, resource or prompt?
- `list_notes`, `get_note`, `create_note`, `delete_note` are tools: the model
  decides when to call them, and some change data.
- `note://{id}` is a resource: read-only data that the user or app attaches to a chat.
- `summarize_notes` is a prompt: a ready-made message the user picks.
- [Anything I would move or change: write your own thought here.]

## Why prompts are rarely used today, and how skills differ
[In your own words: a prompt is picked by the user, few servers use it, and the
MCP maintainers say it has mostly fallen out of use. A skill served over MCP
(step 10) is loaded by the model when it needs it, and works better across clients.]

## What I saw
- Inspector: tools, resources and prompts all worked (see inspector.png). A new note
  could be read by its id right away, but showed up in the resource list a little later.
- Claude: shows the prompt as "Summarize my notes" with a plain text box for category
  (it did not show the enum as a dropdown). A wrong category value ("resource test")
  gave "Failed to attach prompt". A note attached as a resource appeared as a TXT card.
- ChatGPT: [what you saw, including if it showed no resources or prompts].
- list-changed notification: it only reaches clients that keep a `subscriptions/listen`
  stream open on the same handler, so I did not see it in Claude or ChatGPT.

## Run, test, deploy
    npm install
    npm run typecheck
    npm test        # 6 tests
    npm run deploy