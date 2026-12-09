// Choice-only tool-selection eval (the first half of `npm run evals`).
//
// For each prompt in evals/prompts.json, ask the Claude API which tool it would
// call, given the real tool definitions from the server, and compare the choice
// with the expected tool. Nothing is executed: this measures the tool names,
// descriptions and schemas, which is where confusion shows up first.
//
// It never runs a tool. The manual pass in claude.ai and ChatGPT covers what
// this cannot: arguments in practice, widgets and multi-step work.
//
// Needs in .dev.vars (or the environment):
//   ANTHROPIC_API_KEY    to call the Claude API
//   EVAL_MCP_TOKEN       an OAuth access token for the server, to read tools/list
// Optional:
//   EVAL_SERVER_URL      defaults to the deployed Step 17 server
//   ANTHROPIC_MODEL      defaults to claude-sonnet-4-5
//   ANTHROPIC_BASE_URL   defaults to https://api.anthropic.com (a local mock in tests)
//   EVAL_RESULTS_PATH    defaults to evals/results.json
//
// Usage: npm run evals
//
// If there are no Claude API credits, skip this and do the full manual pass in
// both clients instead, then say so in NOTES.md (see
// docs/quratulain-zero-cost-ai-workflow.md).

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, "..");

const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
if (!apiKey) {
  console.error(
    "ANTHROPIC_API_KEY is not set. Add it to .dev.vars, or do the full manual pass in both clients and explain that in NOTES.md.",
  );
  process.exit(1);
}

const model = process.env.ANTHROPIC_MODEL?.trim() || "claude-sonnet-4-5";
const serverUrl =
  process.env.EVAL_SERVER_URL?.trim() || "https://learn-mcp-step-17.laibaaaimran.workers.dev/mcp";
const mcpToken = process.env.EVAL_MCP_TOKEN?.trim();
const apiBase = process.env.ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com";
const resultsPath =
  process.env.EVAL_RESULTS_PATH?.trim() || path.join(root, "evals", "results.json");

const prompts = JSON.parse(await readFile(path.join(root, "evals", "prompts.json"), "utf8"));

/** Read tools/list from the server. Falls back to evals/tools.json if present. */
async function loadTools() {
  const snapshot = path.join(root, "evals", "tools.json");
  try {
    const text = await readFile(snapshot, "utf8");
    console.log("Using tool definitions from evals/tools.json.");
    return JSON.parse(text);
  } catch {
    // No snapshot: fetch from the server.
  }

  if (!mcpToken) {
    console.error(
      "EVAL_MCP_TOKEN is not set, and evals/tools.json does not exist.\n" +
        "Set EVAL_MCP_TOKEN to an access token for the server, or save a tools/list\n" +
        "response as evals/tools.json.",
    );
    process.exit(1);
  }

  const response = await fetch(serverUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${mcpToken}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });

  if (!response.ok) {
    console.error(`tools/list failed: HTTP ${response.status}`);
    process.exit(1);
  }

  const body = await response.json();
  const tools = body?.result?.tools;
  if (!Array.isArray(tools) || tools.length === 0) {
    console.error("tools/list returned no tools.");
    process.exit(1);
  }
  return tools;
}

const tools = await loadTools();
const toolDefs = tools.map((tool) => ({
  name: tool.name,
  description: tool.description ?? "",
  input_schema: tool.inputSchema ?? { type: "object", properties: {} },
}));

async function chooseTool(prompt) {
  const response = await fetch(`${apiBase.replace(/\/$/, "")}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: 512,
      tools: toolDefs,
      tool_choice: { type: "any" },
      messages: [{ role: "user", content: prompt }],
    }),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Claude API HTTP ${response.status}: ${detail.slice(0, 300)}`);
  }

  const body = await response.json();
  const block = (body.content ?? []).find((item) => item.type === "tool_use");
  if (!block) return { tool: null, args: {} };
  return { tool: block.name, args: block.input ?? {} };
}

const rows = [];
let correct = 0;

for (const entry of prompts) {
  let chosen = { tool: null, args: {} };
  let error = null;
  try {
    chosen = await chooseTool(entry.prompt);
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }

  const pass = chosen.tool === entry.expectedTool;
  if (pass) correct += 1;

  rows.push({
    id: entry.id,
    prompt: entry.prompt,
    expected: entry.expectedTool,
    chosen: chosen.tool,
    args: chosen.args,
    pass,
    error,
  });

  console.log(
    `${pass ? "PASS" : "FAIL"}  ${entry.id}  expected=${entry.expectedTool}  chosen=${chosen.tool ?? "-"}${
      error ? `  (${error})` : ""
    }`,
  );
}

const summary = {
  model,
  server: serverUrl,
  ranAt: new Date().toISOString(),
  total: rows.length,
  correct,
  rows,
};

await writeFile(resultsPath, `${JSON.stringify(summary, null, 2)}\n`);

console.log(`\n${correct}/${rows.length} prompts chose the expected tool.`);
const shownPath = path.relative(root, resultsPath);
console.log(
  `Results written to ${shownPath.startsWith("..") ? resultsPath : shownPath}. This pass ran no tools; do the manual pass too.`,
);
if (correct < rows.length) process.exitCode = 1;
