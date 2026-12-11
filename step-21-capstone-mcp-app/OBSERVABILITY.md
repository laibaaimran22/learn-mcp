# OBSERVABILITY.md — Where to look when something breaks

This server answers tool calls, talks to Neon through Hyperdrive, writes queue
messages, runs a Workflow and renders widgets. When a learner or a customer says
"it did the wrong thing", the job is to find the one call and follow it. This
page says where to look, in the order worth trying.

## 1. The audit line for the call

Every tool call writes one JSON line to Workers logs, from `src/audit.ts`, shaped
like this:

```json
{"event":"audit","tool":"list_orders","result":"ok","durationMs":42,"ts":"2026-12-08T19:20:11.004Z","orgId":"...","userId":"...","detail":null}
```

- `result` is `ok`, `error`, `denied` or `confirmation_required`.
- `detail` carries an error message on failure, never a secret or a full customer
  record.
- Arguments are summarised, not dumped, and no token, connection string or
  personal data is written.

Read it live:

```bash
npx wrangler tail --format=pretty
```

Then repeat the call in Claude or ChatGPT. The line for that call appears with
its `tool`, `result` and `durationMs`.

## 2. Logs and traces in the dashboard

Cloudflare dashboard → your Worker → **Logs** (live and historical) and
**Traces**. A trace follows one request through the Worker, the Hyperdrive
connection and any queue or Workflow step it starts, so the slow part is visible
rather than guessed.

Search by `event:"audit"` to see only tool calls, or by `tool` name to see one
tool's history across users.

## 3. Background work

- **Queue:** `learn-mcp-step-20-events` publishes events; failures appear as
  `event:"event_delivery_failed"` lines with the `eventId`, and then in the
  dead-letter queue.
- **Workflow:** dashboard → **Workflows** → `generate-sales-report-step20`. Each
  step shows its own status and retries, which is why a report can be "still
  running" rather than "failed".

A tool call that starts background work returns quickly; the work continues
after the response. Follow it in the Workflow view, not in the tool result.

## 4. Tests and evals before blaming production

```bash
npm test                     # 183 tests in the Workers runtime
npm run check:architecture   # boundaries in ARCHITECTURE.md
npm run eval:retrieval       # retrieval questions against the dev branch
```

The tests use a fake database and prove the tool logic; `verify-tools` proves the
real SQL; `eval:retrieval` proves the search still finds and abstains correctly.
If a test fails, fix the cause, not the assertion.

## 5. What is deliberately not logged

- Session tokens, API keys, `BETTER_AUTH_SECRET`, `CONFIRMATION_HMAC_SECRET`,
  connection strings and Hyperdrive strings.
- Full customer records, emails, phone numbers and free-text notes.
- Widget payloads and tool arguments in full.

If a bug cannot be diagnosed without one of these, reproduce it with test data
rather than adding the field to the log.
