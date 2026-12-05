https://learn-mcp-step-04.laiba-imran.workers.dev/mcp

# Step 04: Auth notes

## What I built

This step protects the MCP server with OAuth using Better Auth. D1 stores authentication data, while Workers KV stores notes. The Worker checks the signed-in user's current company membership and role, then scopes note access with the verified user and company IDs. The server exposes five tools: list notes, get a note, create a note, delete a note, and list company members (admins only).

## Run locally

From this folder, run `npm install` and `npm run dev`. Run the test suite with `npm test`.

Result: 24 tests passed (24/24), 0 failed, exit 0 (Vitest v5.1.2, 43.44s, 5 test files). Typecheck (`npm run typecheck`) also passed with 0 errors.

## My Involvement and AI Assistance

The implementation code for Better Auth, OAuth, organization authentication, MCP authentication and D1 migrations was written with AI assistance. I did not write the implementation from scratch.

I personally ran the required terminal commands and completed the relevant setup tasks through the Cloudflare dashboard in the browser. The D1 database configuration and migration process were completed with AI guidance.

I tested the email and OAuth connection flows, including the connection process in Claude and ChatGPT. During testing, I encountered repeated authentication issues, including consent screens appearing again and token authorization problems.

I shared the errors with ChatGPT and Claude and followed their suggested fixes. After applying the fixes, I continued testing the authentication flow.

The five-minute project defence video is still pending.

### Reflection

- **What I learned:** I got practical exposure to setting up authentication, configuring a database and testing OAuth connections.
- **What was difficult:** Repeated consent screens and token authorization issues during OAuth testing.
- **What I want to learn next:** I want to understand how OAuth, access tokens, consent screens and Better Auth work internally, rather than relying only on AI-generated code.

