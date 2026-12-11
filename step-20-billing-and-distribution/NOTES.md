`https://learn-mcp-step-20-production.laibaaaimran.workers.dev/mcp`

# NOTES.md — Step 20: Billing and Distribution

## Live Step 20 MCP Endpoint

`https://learn-mcp-step-20-production.laibaaaimran.workers.dev/mcp`

Status: Deployed to dev, staging and production. Tests pass (24 files, 183 tests). Architecture check passes (billing.ts uses tenantKeyForOrganization; upgrade_plan has scopeChallenge). Cross-client screenshots saved as `claude.png` and `chatgpt.png`. Defence video pending.

Defence video status: Will record after completing the project.

## Cross-client tests

- Claude: `claude.png` saved. Tested `get_my_plan`, upgrade to Pro via Stripe Checkout, and the usage limit message.
- ChatGPT: `chatgpt.png` saved. Tested `get_my_plan` and upgrade to Pro via Stripe Checkout.

## Environments

- Dev: `https://learn-mcp-step-20.laibaaaimran.workers.dev/mcp`
- Staging: `https://learn-mcp-step-20-staging.laibaaaimran.workers.dev/mcp`
- Production: `https://learn-mcp-step-20-production.laibaaaimran.workers.dev/mcp`

## Verification

| Check | Result |
|---|---|
| `npm test` | 24 files, 183 tests passed. |
| `npm run check:architecture` | Passed. |
| `npm run db:migrate` | Applied `0014_billing.sql`. |
| Stripe | Test mode only. Products, prices, webhook and secrets configured. |

## Reflection

**What I learned:** billing must be enforced on the server for every call, and payment must happen on Stripe's page outside the chat.

**What was hard:** keeping the free D1 limit by sharing one database across environments, and making the webhook update the right company from a session ID.

**What I will learn next:** how to add more plans and usage-based pricing.