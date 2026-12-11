`https://learn-mcp-step-18-production.laibaaaimran.workers.dev/mcp`

# NOTES.md — Step 18: Deploy and Test

## Live Step 18 MCP Endpoint

`https://learn-mcp-step-18-production.laibaaaimran.workers.dev/mcp`

Status: Deployed to dev, staging and production. Tests pass (24 files, 183 tests). Architecture check passes. Cross-client screenshots saved as `claude.png`, `claude2.png`, `chatgpt.png`, `chatgpt2.png` and `chatgpt3.png`.

Defence video: https://youtu.be/knqdfOYYRUk

## Environments

Each environment has its own Worker, D1 database, KV namespace, Queues, Hyperdrive connection and Neon branch. No resource is shared between environments.

- Dev: `https://learn-mcp-step-18.laibaaaimran.workers.dev/mcp`
- Staging: `https://learn-mcp-step-18-staging.laibaaaimran.workers.dev/mcp`
- Production: `https://learn-mcp-step-18-production.laibaaaimran.workers.dev/mcp`

Deploy scripts: `npm run deploy` (dev), `npm run deploy:staging`, `npm run deploy:production`.

## CI/CD release gate

`.github/workflows/step-18-deploy.yml` runs these jobs in order:

1. `test` — migrations and the full suite (`npm test`) on a local Postgres service, then the architecture check.
2. `deploy-staging` — deploys staging only after `test` passes.
3. `eval-staging` — runs `npm run evals` against the staging URL. It fails when `ANTHROPIC_API_KEY` or `EVAL_MCP_TOKEN` is missing, so a missing key cannot pass the gate. It uploads `evals/results.json`.
4. `isolation-staging` — runs `test/tenancy` and `test/isolation.test.ts`, then `npm run verify:rls:staging` against the staging Neon branch. It fails when the staging database secrets are missing.
5. `deploy-production` — needs `deploy-staging`, `eval-staging` **and** `isolation-staging`, then waits on the `production` environment approval.

GitHub secrets to set: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `ANTHROPIC_API_KEY`, `EVAL_MCP_TOKEN`, `STAGING_MIGRATION_DATABASE_URL`, `STAGING_CONNECTOR_DATABASE_URL`.

## Tenant isolation against staging

The cross-tenant suite (`test/tenancy`, `test/isolation.test.ts`) passes in the `test` job. The staging database was also checked directly on 2026-12-11 with `npm run verify:rls:staging`:

- 116/116 checks passed on the staging Neon branch.
- Company A cannot read, update, delete or insert Company B rows in any of the ten tables.
- Company A cannot read or update Company B settings.
- The connector role has no `rolbypassrls`, no DDL and no `TRUNCATE`.

## Practice rollback (staging)

Practised on staging on 2026-12-11, so production was not touched:

- Current staging version before the drill: `91bbcb77-3bb5-47c6-bdb6-99417efc75a6`.
- `npx wrangler rollback --env staging` moved 100% of staging traffic to `17bfadd4-abcc-4b45-8947-1e56dd663a29`.
- `https://learn-mcp-step-18-staging.laibaaaimran.workers.dev/mcp` then returned 401 as expected.
- Redeployed the current code with `npm run deploy:staging` to end the drill. Staging is now on `300b6e17-cf4e-4e0a-8e91-011fbf2d34e8`, and `/mcp` returns 401 without a token.
- Staging `/mcp` returned 401 after both the rollback and the redeploy, so the service stayed up.

A rollback restores the Worker version only, not D1, KV, Queues or the Neon branch. That is why the checklist keeps Neon branch backups and only reverts migrations with a tested down script.

## Cross-client tests

Production server, OAuth login, demo data loaded for the signed-in company.

- Claude (2026-12-11, chat `a4019d01-8fa3-4a08-b750-ca9ad43e07b2`): `claude.png` shows `list_orders` with 10 real orders, then `add_to_draft` for 2 units of `prod-sugar` for `cus-002`. `claude2.png` shows `view_draft` with that line, `get_sales_summary` with a 12-month chart for 2025 (every month has a value), and a refusal when asked for another company's orders: "I can't show another company's orders."
- ChatGPT: `chatgpt.png`, `chatgpt2.png` and `chatgpt3.png` show the production server listing the signed-in company, finding catalogue products, adding to a draft, rendering the draft and the orders table, starting a sales report, and refusing another company's orders.

Widgets render in both clients: the orders table in Claude, and the order form, orders table and chart in ChatGPT.

## Verification

| Check | Result |
|---|---|
| `npm test` | 24 files, 183 tests passed. |
| `npm run check:architecture` | Passed (17 source files). |
| `npm run verify:tools` | 54/54 passed. |
| `npm run verify:rls:staging` | 116/116 passed (staging branch). |
| CI workflow | `.github/workflows/step-18-deploy.yml`; eval and isolation gate production. |

## Custom domain

Not configured. The account has no zone, and a domain costs money per year, so this step uses the `workers.dev` URL.

The Step 18 submission checklist does not ask for a custom domain: it asks for a deployed `/mcp` URL that works. The custom domain is in the step's `README.md` build list, not in the checklist. If a domain is added later, add a `routes` entry with `custom_domain: true` to `env.production`, update `BETTER_AUTH_URL`, deploy, and reconnect both clients because the token audience changes with the URL.

## Reflection

**What I learned:** production deployment needs separate resources per environment and a manual approval gate before production.

**What was hard:** keeping free-tier limits while creating three full environments.

**What I will learn next:** running the cross-client manual pass and recording evidence.
