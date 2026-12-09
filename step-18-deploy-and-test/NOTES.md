`https://learn-mcp-step-18-production.laibaaaimran.workers.dev/mcp`

# NOTES.md — Step 18: Deploy and Test

## Live Step 18 MCP Endpoint

`https://learn-mcp-step-18-production.laibaaaimran.workers.dev/mcp`

Status: Deployed to dev, staging and production. Tests pass (24 files, 183 tests). Architecture check passes. Cross-client screenshots saved as `claude.png` and `chatgpt.png`. Defence video pending.

Defence video status: Will record after completing the project.

## Cross-client tests

- Claude: `claude.png` saved. Tested company list, product search, draft, report, orders, chart and tenant isolation. Tested without demo data.
- ChatGPT: `chatgpt.png` saved. Tested report, orders, chart and tenant isolation. Tested with demo data; demo data loaded for the signed-in company.

## Environments

- Dev: `https://learn-mcp-step-18.laibaaaimran.workers.dev/mcp`
- Staging: `https://learn-mcp-step-18-staging.laibaaaimran.workers.dev/mcp`
- Production: `https://learn-mcp-step-18-production.laibaaaimran.workers.dev/mcp`

## Verification

| Check | Result |
|---|---|
| `npm test` | 24 files, 183 tests passed. |
| `npm run check:architecture` | Passed (17 source files). |
| `npm run verify:tools` | 54/54 passed. |
| CI workflow | `.github/workflows/step-18-deploy.yml` added; needs GitHub secrets. |

## Reflection

**What I learned:** production deployment needs separate resources per environment and a manual approval gate before production.

**What was hard:** keeping free-tier limits while creating three full environments.

**What I will learn next:** running the cross-client manual pass and recording evidence.
