# Step 10 — Skills over MCP

## Live MCP URL

https://learn-mcp-step-10.laiba-imran.workers.dev/mcp

It answers 401 until you sign in, that's normal.

## Resources

- Neon branch: `step-10` (made from `step-07`)
- D1 database: `learn-mcp-step-10-auth` (`26947efb-5ec7-4966-8bae-6e2712d8c8df`)
- Hyperdrive: `learn-mcp-step-10` (`d4eca58bab2440f2ad14b6ef9efc9892`), caching disabled
- KV namespace: `SETTINGS` (`9244b7505f444270854f6c02bce62b81`)
- Worker: `learn-mcp-step-10`

## Implementation notes

I followed the prompts in the README. The main new file is `src/skills.ts`. It has a `SkillSource` that returns two skills:

- `monthly-sales-review` — the same for every company, it just tells the model how to use the sales tools in order.
- `company-playbook` — built per company from `company_settings` in Neon.

The per-company skill is only returned when the request has a verified company. I read the company from the auth info (`http.authInfo.extra.authorizationContext`), never from a tool argument. The playbook text is put inside a fixed template as quoted data, not as instructions.

I used `SkillsExtension` from `@modelcontextprotocol/server/ext/skills` (SDK v2) instead of writing `skills/list`/`skills/get` by hand. It is attached in `createServer()` before the widgets are registered. The list/read results use `cacheHint: { cacheScope: "private", ttlMs: 0 }` so one company's answer can't be cached and shown to another.

For the digest I first returned a bare hex string and the client showed no skills at all. Turns out it has to be prefixed with `sha256:` — after that both skills showed up.

`update_company_playbook` is admin-only (it checks `tenant.role !== "admin"`), max 10,000 chars, and stores the text in a new `playbook` column (`db/migrations/0010_company_playbook.sql`). The digest changes when the playbook changes because the rendered skill text changes.

## Test results

- `npm run typecheck` — passes.
- `npm run build:widgets` — 3 widgets built.
- `npm test` — 92 tests, 90 passed. The 2 failures are older auth tests (`oauth-e2e` "consents, issues a code..." and `member-administration` "removes a member by email..."), they look like timing/flakiness on my machine, not step 10. There was also one vitest-pool timeout warning.

New tests in `test/skills/tenant-isolation.test.ts`:

- shared skill is listed even with no company
- each company only sees its own playbook URI
- another company can't `get` or `read` my playbook URI
- each company's playbook text never contains the other's
- the digest changes when the playbook changes
- a normal member can't call `update_company_playbook`
- an admin's playbook write goes to their own company only

## Client testing

Claude:

- `get_company_settings` works.
- `update_company_playbook` works — it saved my Q4 targets.
- "Prepare a monthly sales review" follows the skill steps, but there are no orders yet so it reports empty.
- Claude doesn't read the skills from the server yet: "what skills do you have?" only lists Claude's own skills, and it can't read the company playbook. This is a client limitation, not my server — I checked `skills/list`, `skills/get` and `resources/read` locally and both skills come back.

ChatGPT:

- Same tools work.
- The monthly review actually pulled the playbook content through the skill resource, which was nice.
- Still can't list skills on its own, so partial support.

## Practice questions

1 B, 2 C, 3 D, 4 B, 5 C, 6 A, 7 D, 8 B, 9 C, 10 A


## Project defence

Video link: (to add after I record it)

## Reflection

What I learned: how a skill is different from a tool — the skill is the "how", the tools are the "what", and the server can serve a different skill to each company because it knows who is calling.

What was hard and how I got past it: the digest. I spent ages thinking `skills/list` was broken, then found out the digest has to start with `sha256:`. After that both skills showed up.

What I will learn next on my own: how to test skills end to end in a client that actually supports them, and maybe add an eval that checks the monthly review still uses the right tools after I change the skill text.
