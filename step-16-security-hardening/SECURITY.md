# SECURITY.md — Step 16: Security Hardening for MCP Servers

## Threat model

### Assets
- Business data in Neon (customers, products, orders, order items, reports, events, company settings).
- Auth data in D1 (users, sessions, organizations, members).
- Per-user state in Durable Objects (drafts, rate limits).
- Secrets: `BETTER_AUTH_SECRET`, `CONFIRMATION_HMAC_SECRET`, Neon connector passwords, Workers AI token.
- Tenant isolation between companies sharing one database.

### Attackers
- A signed-in user from another company trying to read or write our data.
- A malicious or compromised MCP client replaying or tampering with tokens and confirmations.
- An outsider who can write data that later reaches the model (customer/product names, CSV imports, notes, playbook text, event payloads).
- An attacker who steals a token issued for a different service and replays it here.
- An insider or compromised account abusing powerful tools.

### Entry points
- `/mcp` Streamable HTTP endpoint (all tool calls).
- OAuth authorization and token endpoints (`/api/auth/*`).
- Queue consumers, Workflow steps, task and event handlers (background).
- D1 and Neon over Hyperdrive (data plane).
- Widgets rendered in the chat (untrusted text on screen).

### Top risks and fixes

| # | Risk | Fix | Test |
|---|------|-----|------|
| 1 | Token for another audience replayed at this server | `requireMcpAuth` verifies issuer, audience (`MCP_RESOURCE`) and expiry; audience mismatch rejected | `test/oauth-hardening.test.ts` |
| 2 | Token passthrough to downstream services | Server uses its own connector credentials via Hyperdrive; never forwards user tokens | code review / no token in outbound calls |
| 3 | Cross-tenant data access | Tenant context from verified token only; RLS per transaction; cross-tenant test suite | `test/isolation.test.ts`, `test/tenancy/*` |
| 4 | Over-privileged tools | Per-tool scopes via `requireScopes`; 401/403 responses | `test/authorization.test.ts` |
| 5 | Destructive action without approval | Elicitation + sealed `requestState` (HMAC, 5 min, bound to company/user/tool/args) + two-call fallback | `test/confirmation.test.ts` |
| 6 | Confirmation replay / tampering / cross-tenant reuse | Single-use tracking in D1; args hash check; bind check | `test/confirmation.test.ts` |
| 7 | Unvalidated input (oversized/malformed) | Tight Zod schemas with max lengths/ranges/enums; server-side checks | `test/primitives.test.ts`, `test/business-tools.test.ts` |
| 8 | Prompt injection through data | Data marked untrusted in tool results; skills treat playbook as data; injection test shows no write | `test/injection.test.ts` |
| 9 | Secrets in code/logs/results | Secrets only via Wrangler; structured logs exclude secrets/PII; `.dev.vars.example` only | `test/audit.test.ts` |
| 10 | Stale authority in background work | Re-check membership/role before consequential action; service identity for jobs with no user | `test/tasks.test.ts`, workflow publish step |
| 11 | Rate-limit abuse | Per-user Durable Object counter (20 writes/min) | `test/durable/user-state.test.ts` |
| 12 | Leaky caches across tenants | `cacheScope: "private"` on company-dependent reads | `test/skills/tenant-isolation.test.ts` |

## Secret rotation

- `BETTER_AUTH_SECRET`: rotate via `wrangler secret put BETTER_AUTH_SECRET`; re-issue sessions (users re-sign-in). Never commit.
- `CONFIRMATION_HMAC_SECRET`: rotate independently via `wrangler secret put CONFIRMATION_HMAC_SECRET`; in-flight confirmations become invalid (fail closed).
- Neon connector password: rotate in Neon, update Hyperdrive connection string, re-run `npm run db:connector-urls`.
- Workers AI token: rotate in Cloudflare dashboard; update `WORKERS_AI_API_TOKEN` secret.

## Notes
- Audit logs are structured JSON lines in Workers logs; no separate audit table or migration is used.
- Destructive tools needing confirmation: `remove_member`, `submit_draft`, `create_order`, `approve_report`. `clear_draft` only clears the user's own draft and changes no business data, so it does not ask for confirmation.
- Confirmation tokens expire after 5 minutes and are single-use.
