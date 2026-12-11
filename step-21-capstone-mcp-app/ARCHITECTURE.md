# ARCHITECTURE.md — Step 17: Server boundaries

This file lists the boundaries of the Stockroom MCP server and what enforces
them. It is written for two readers: the learner reading the code, and a coding
agent changing it. `scripts/check-architecture.mjs` (run by `npm run
check:architecture` and by CI) fails a change that crosses a boundary, naming the
rule, the file and what it found.

The rules describe the code as it is today. Changing a rule is its own commit,
separate from the code the rule governs.

## The rules

### Rule 1 — Only `tenant.ts` sets the tenant

The current company is set on the database connection with
`set_config('app.tenant_id', ...)`, inside a transaction, and only
`src/tenant.ts` does it. Every other module asks the tenant module for the
company it may act for.

- **Why:** row-level security is only as strong as the number of places that can
  choose the tenant. One place is auditable; five are not.
- **Checked by:** a search for `set_config` outside `tenant.ts`.

### Rule 2 — Only `database.ts` touches the PostgreSQL driver

`src/database.ts` is the only file that may import `pg`, construct a `Client` or
`Pool`, or hold a connection string. Tools, queries and workflows call the
helpers it exports.

- **Why:** one place opens connections, starts transactions, rolls back and
  decides how errors are reported. A tool that imports `pg` bypasses all of it.
- **Checked by:** a search for `from "pg"`, `require("pg")`, `new Client(` and
  `new Pool(` outside `database.ts`.

### Rule 3 — Tenant-scoped keys come only from the tenant helpers

KV keys, Durable Object names and cache entries that belong to a company start
with `org:<orgId>:` and are built by the tenant helpers. Only `tenant.ts` and
`confirmation.ts` may build an `org:` prefix by hand.

- **Why:** a hand-built key is how one company's cached answer reaches another.
- **Checked by:** a search for a template literal or concatenation starting
  `org:` outside the two allowed files.

### Rule 4 — No tool input carries caller-supplied identity

No `inputSchema` has a field named `orgId`, `userId`, `organizationId` or
`tenantId`. The company and user come from the verified token only.

- **Why:** a tenant ID in the input is a tenant switch, and it would let any
  signed-in user read another company's data by guessing an ID.
- **Checked by:** an AST walk over the source that finds these property names
  inside an `inputSchema`.

### Rule 5 — No owner credentials in the Worker

`src/` never mentions `DATABASE_URL`. The Worker reaches Neon only through
Hyperdrive as the connector role.

- **Why:** the owner role can bypass row-level security. It belongs to migration
  scripts, not to the code that answers requests.
- **Checked by:** a search for `DATABASE_URL`.

### Rule 6 — Row-level security is changed by migrations, never at run time

No source file runs `ENABLE ROW LEVEL SECURITY`. Policies live in
`db/migrations/`, reviewed like any other schema change.

- **Why:** a request that can turn off a policy is a request that can turn it off
  for everyone.
- **Checked by:** a search for `ENABLE ROW LEVEL SECURITY`.

### Rule 7 — Every write tool declares its scope challenge

Every tool registered with `readOnlyHint: false` also declares a
`scopeChallenge` (the scope and approval it needs), except `create_purchase_order`, which
confirms through the sealed elicitation flow instead.

- **Why:** the annotations, the scope check and the confirmation are one
  decision. Splitting them is how a write tool ends up with no gate at all.
- **Checked by:** an AST walk over `registerTool` and `registerAppTool` calls.

## What the check cannot catch

The check is a set of searches and a small AST walk. It cannot see:

- whether a query is scoped correctly inside the SQL it runs, only who may open
  the transaction;
- whether a tool's description misleads the model;
- whether a confirmation token is bound to the right company at run time (the
  tests cover that);
- boundary crossings across files it is not told about, or in `.js` and `.mjs`
  files, which it skips;
- anything at deploy time: bindings, secrets and Hyperdrive configuration.

Those are covered by the test suite, the evals and the logs, not by this file.

## Running it

```bash
npm run check:architecture
```

It fails (exit code 1) when the source directory is missing, empty or
unparseable, so a broken check cannot pass silently. `ARCH_CHECK_SRC_DIR` points
it at another directory, which the tests use to prove each rule fires.
