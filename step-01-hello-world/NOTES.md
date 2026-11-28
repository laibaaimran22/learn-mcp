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

## Deploy
    npx wrangler login
    npm run deploy

## Connected clients
- Claude (claude.ai custom connector): works, see claude.png
- ChatGPT (custom MCP server): works, see chatgpt.png