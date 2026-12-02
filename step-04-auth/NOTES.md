https://learn-mcp-step-04.laiba-imran.workers.dev/mcp

# Step 04: Auth notes

## What I built

This step protects the MCP server with OAuth using Better Auth. D1 stores authentication data, while Workers KV stores notes. The Worker checks the signed-in user's current company membership and role, then scopes note access with the verified user and company IDs. The server exposes five tools: list notes, get a note, create a note, delete a note, and list company members (admins only).

## Run locally

From this folder, run `npm install` and `npm run dev`. Run the test suite with `npm test`.

## Project defence

**PLACEHOLDER — add the public recording link after recording the five-minute defence.**
