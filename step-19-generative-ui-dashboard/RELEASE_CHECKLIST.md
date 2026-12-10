# Release Checklist (Step 19)

## Versioning
- [ ] Update version in package.json.
- [ ] Tag release `step-19-done` only after user approval.

## Changelog
- [ ] Summarise features, fixes and migrations since Step 17.

## Gradual rollout
- [ ] Deploy to dev and smoke test.
- [ ] Deploy to staging and run evals.
- [ ] Manual approval gate before production.

## Rollback
- [ ] Keep previous Worker version available via Cloudflare rollback.
- [ ] Keep Neon branch backups; do not delete branches.
- [ ] Revert migration only with a tested down script.

## Post-release checks
- [ ] Health check `/mcp` on production.
- [ ] Review Cloudflare logs and queue DLQs.
- [ ] Confirm no secrets in git history.
