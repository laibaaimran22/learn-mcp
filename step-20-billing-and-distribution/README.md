# Step 20: Billing and Distribution: Charging for Your Server and Listing It

Charge for the server and put it in front of paying customers. Plans, per-company usage limits, Stripe Checkout outside the chat, and a webhook that upgrades the right company.

> 🏬 **Stockroom's ask:** Stockroom is going live with paying customers. It needs a price, a usage limit per company, and a safe way to take payment without handling card data in the chat.

## Live Step 20 MCP Endpoint

`https://learn-mcp-step-20-production.laibaaaimran.workers.dev/mcp`

## Environments

- Dev: `https://learn-mcp-step-20.laibaaaimran.workers.dev/mcp`
- Staging: `https://learn-mcp-step-20-staging.laibaaaimran.workers.dev/mcp`
- Production: `https://learn-mcp-step-20-production.laibaaaimran.workers.dev/mcp`

## What you will build

A billing layer on top of the sales server: per-company plans and usage limits, a `get_my_plan` tool, an `upgrade_plan` tool that returns a Stripe Checkout link, a webhook that upgrades the right company after payment, and an MCP directory listing.

## Key concepts

- **Plan**: A named tier (Free, Pro, Team) with a monthly usage limit, stored per company.
- **Usage limit**: Enforced on the server for every tool call, per company, via a Durable Object counter.
- **Stripe Checkout**: Payment happens on Stripe's page, outside the chat. The server only creates the session and verifies the webhook.
- **Webhook**: Stripe calls back with a session id; the server maps it to the company and upgrades the plan.

## Submission checklist

Submit through your **fork**, following [SUBMITTING.md](../SUBMITTING.md). ⛔ Do not open a pull request to the bootcamp repo.

- [ ] Your fork is synced with the bootcamp repo
- [ ] All code for this step is in `step-20-billing-and-distribution/` and pushed to your fork
- [ ] No secrets are committed (`.dev.vars.example` only)
- [ ] The server is deployed to your own Cloudflare account and the `/mcp` URL works
- [ ] Tenant isolation: plans and usage are counted per company
- [ ] It works in claude.ai or Claude Desktop
- [ ] It works in ChatGPT (custom MCP server)
- [ ] Screenshots are committed in this step's folder as `claude.png` and `chatgpt.png`, showing `get_my_plan` and `upgrade_plan` in **Claude** and **ChatGPT**
- [ ] NOTES.md starts with this step's live `/mcp` URL
- [ ] **[Reflection](../docs/take-charge-of-your-own-learning.md#after-each-step-reflect):** `NOTES.md` ends with three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own
- [ ] Tagged `step-20-done` and pushed (in GitHub Desktop: **History**, right-click the commit, **Create Tag…**, then **Push origin**)
- [ ] Submitted once through the [form](https://forms.gle/u1m8F7UjDJxk3J9M6), or your response there updated: fork URL, the last step you completed and its live server URL (see [SUBMITTING.md](../SUBMITTING.md#8-submit-your-work))

## References

- [Stripe Checkout](https://stripe.com/docs/payments/checkout)
- [Cloudflare Workers](https://developers.cloudflare.com/workers/)

---

← [Step 19: Generative UI: An Intent-Driven Sales Dashboard](../step-19-generative-ui-dashboard/) · [Roadmap](../README.md#roadmap) · [Step 21: Capstone](../step-21-capstone-mcp-app/) →
