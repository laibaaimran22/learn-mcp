Live MCP URL: https://learn-mcp-step-01.laiba-imran.workers.dev/mcp

# Step 01 Notes: Hello World MCP Server

A minimal remote MCP server on Cloudflare Workers with two tools: `greet` and `get_time`.

## Run locally
    npm install
    npm run dev
Then open the MCP Inspector and connect (Streamable HTTP) to http://127.0.0.1:8787/mcp

## Test
    npm test
Sends 20 concurrent `greet` calls and checks every response has its own name.

Result: 2 tests passed (2/2), 0 failed, exit 0 (Vitest v5.1.2, 7.58s). Typecheck (`npm run typecheck`) also passed with 0 errors.

## Deploy
    npx wrangler login
    npm run deploy

## Connected clients
- Claude (claude.ai custom connector): works, see claude.png
- ChatGPT (custom MCP server): works, see chatgpt.png

## My Involvement and Learning

I opened the project in VS Code and personally ran `npm install` and `npm run dev` to set up and test it locally.

For the Cloudflare Worker, Claude provided the required commands and guidance. I followed those commands myself to create and deploy the Worker.

After deployment, I personally connected the MCP server with Claude and ChatGPT. I used prompts in both clients to check whether the tools were available and working correctly.

I encountered some errors during the process. I shared the error messages with Claude, followed its troubleshooting guidance and applied the suggested fixes. This helped me understand the deployment and testing workflow better.

### Reflection

- **What I learned:** How to run an MCP server locally, deploy it to Cloudflare Workers and connect it to AI clients.
- **What was difficult:** Resolving errors during setup and deployment.
- **What I want to learn next:** I want to understand the MCP request-handling process and server implementation in more detail.