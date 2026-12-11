# Release Checklist (Step 18)

## Versioning
- [ ] Update version in package.json.
- [ ] Tag release `step-18-done` only after user approval.

## Changelog
- [ ] Summarise features, fixes and migrations since Step 17.

## Gradual rollout
- [x] Deploy to dev and smoke test. (`/mcp` returns 401 without a token.)
- [x] Deploy to staging.
- [ ] Run evals against staging (needs `ANTHROPIC_API_KEY`; CI fails if it is missing).
- [ ] Manual approval gate before production (`production` environment in GitHub Actions).

## Rollback
- [x] Practice rollback done on staging, 2026-12-11: rolled back to `17bfadd4-abcc-4b45-8947-1e56dd663a29`, checked `/mcp`, then redeployed.
  - Command: `npx wrangler rollback --env staging`
  - Production command: `npx wrangler rollback --env production`
- [ ] Keep previous Worker version available via Cloudflare rollback.
- [ ] Keep Neon branch backups; do not delete branches.
- [ ] Revert migration only with a tested down script.

## Tenant isolation before production
- [x] Cross-tenant suite passes in CI (`test/tenancy`, `test/isolation.test.ts`).
- [x] `npm run verify:rls:staging` passes against the staging Neon branch (116/116 on 2026-12-11).
- [x] `deploy-production` needs `deploy-staging`, `eval-staging` and `isolation-staging`.

## Custom domain
- [ ] Add the domain to the Cloudflare account.
- [ ] Add `routes` with `custom_domain: true` to `env.production` and deploy.
- [ ] Update `BETTER_AUTH_URL` and reconnect the clients, because the token audience changes with the URL.

## Post-release checks
- [ ] Health check `/mcp` on production.
- [ ] Review Cloudflare logs and queue DLQs.
- [ ] Confirm no secrets in git history.
