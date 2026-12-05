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
- I would keep the tools as the main interface since prompts are rarely used across clients; resources are useful for attaching data but the tools do the actual work.

## Why prompts are rarely used today, and how skills differ
A prompt is picked by the user, few servers use it, and the MCP maintainers say it has mostly fallen out of use. A skill served over MCP (step 10) is loaded by the model when it needs it, and works better across clients.

## What I saw
- Inspector: tools, resources and prompts all worked (see inspector.png). A new note
  could be read by its id right away, but showed up in the resource list a little later.
- Claude: shows the prompt as "Summarize my notes" with a plain text box for category
  (it did not show the enum as a dropdown). A wrong category value ("resource test")
  gave "Failed to attach prompt". A note attached as a resource appeared as a TXT card.
- Claude tool test conversation (5 prompts):
  1. "Save a note: I called Ali at Karachi Foods, he wants a price list on Friday." →
     Saved: "Call with Ali, Karachi Foods" (category: call), body: "Called Ali at Karachi
     Foods. He wants a price list on Friday."
  2. "Add a follow-up note: send the price list to Ali by Friday." →
     Saved: "Send price list to Ali, Karachi Foods" (category: follow-up), due by Friday.
  3. "Show me only my follow-up notes." → Returned one follow-up note:
     "Send price list to Ali, Karachi Foods" (id 7e10b708).
  4. "Show me the full note about the call with Ali." → Returned the note with full
     body: "Call with Ali, Karachi Foods" (category: call), "Called Ali at Karachi Foods.
     He wants a price list on Friday."
  5. "Delete the note about the call with Ali." → Deleted "Call with Ali, Karachi Foods";
     the follow-up note about sending the price list remained saved.
- ChatGPT: [$stockroom-step-03] summarize my notes
Worked for 4s
Here’s a summary of your saved notes:
- Ali — Karachi Foods: You called Ali, and he wants a price list on Friday.
- Follow-up: Send the price list to Ali at Karachi Foods by Friday.
- Resource test notes: 2 meeting notes saying “Attached as a resource.”.
- list-changed notification: it only reaches clients that keep a `subscriptions/listen`
  stream open on the same handler, so I did not see it in Claude or ChatGPT.

## Run, test, deploy
    npm install
    npm run typecheck
    npm test        # 6 tests
    npm run deploy

Result: 6 tests passed (6/6), 0 failed, exit 0 (Vitest v5.1.2, 10.95s). Typecheck (`npm run typecheck`) also passed with 0 errors.

## My Involvement and Learning

For this step, AI wrote the implementation code. AI assisted by providing the instructions and helping me place the code into `src/index.ts`.

I personally used the MCP Inspector to test the resources and prompts. I added the server, opened the Resources tab, read notes, tested the resource template with an ID, ran `create_note` and reconnected to check the available resource URIs.

I also tested the prompt with and without arguments. I followed the provided testing instructions and shared the results for review.

In Claude, I observed a prompt attachment error and captured a screenshot. AI helped me identify that the category value was not one of the accepted values. I also asked ChatGPT for help understanding the issue.

In ChatGPT, I tested the notes functionality and observed that it returned a summary containing the saved information, including the follow-up for Ali at Karachi Foods.

AI wrote the implementation code and assisted with the testing instructions and interpretation of some results. I personally performed the client and MCP Inspector tests.

### Reflection

- **What I learned:** How MCP resources, resource templates, prompts and notifications work together.
- **What was difficult:** Understanding the prompt attachment error and the accepted category values.
- **What I want to learn next:** I want to understand how resource updates and notifications are communicated to connected clients.