import { readFileSync } from "node:fs";
import { Client } from "pg";

const production = process.argv.includes("--production");
const enterprise = process.argv.includes("--enterprise");
const connectionString = enterprise
  ? process.env.ENTERPRISE_MIGRATION_DATABASE_URL
  : production
    ? process.env.PRODUCTION_MIGRATION_DATABASE_URL
    : process.env.MIGRATION_DATABASE_URL;

if (!connectionString?.trim()) {
  throw new Error("A migration database URL is required.");
}

const THRESHOLD = 0.65;
const TOP_K = 3;

// Deterministic test embedder (mirrors src/embeddings.ts).
function hashText(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}
function deterministicEmbedding(text) {
  const rng = seededRandom(hashText(text.trim().toLowerCase()));
  const vector = new Array(1024);
  let norm = 0;
  for (let i = 0; i < 1024; i++) {
    const v = rng() * 2 - 1;
    vector[i] = v;
    norm += v * v;
  }
  const scale = 1 / Math.sqrt(norm || 1);
  for (let i = 0; i < 1024; i++) vector[i] *= scale;
  return vector;
}

const token = process.env.WORKERS_AI_API_TOKEN;
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const useReal = Boolean(token?.trim() && accountId?.trim());

async function embedOne(text) {
  if (!useReal) return deterministicEmbedding(text);
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/baai/bge-m3`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: [text] }),
    },
  );
  if (!response.ok) throw new Error(`Workers AI failed: ${response.status}`);
  const json = await response.json();
  const data = json?.result?.data ?? json?.data;
  if (!Array.isArray(data) || data.length !== 1) throw new Error("bad embedding shape");
  return data[0];
}

const questions = JSON.parse(readFileSync(new URL("../evals/retrieval.json", import.meta.url), "utf8"));

const client = new Client({ connectionString });
await client.connect();

let foundTop3 = 0;
let answerableTotal = 0;
let abstainCorrect = 0;
let abstainTotal = 0;

try {
  for (const q of questions) {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [q.company]);
    const embedding = await embedOne(q.question);
    const vector = `[${embedding.join(",")}]`;
    const rows = await client.query(
      `SELECT document_id, line, 1 - (embedding <=> $1::vector) AS similarity
       FROM public.policy_passages
       WHERE org_id = $2 AND embedding IS NOT NULL
         AND (1 - (embedding <=> $1::vector)) >= $3
       ORDER BY embedding <=> $1::vector
       LIMIT $4`,
      [vector, q.company, THRESHOLD, TOP_K],
    );

    const isAbstain = q.expected === "abstain";
    if (isAbstain) {
      abstainTotal += 1;
      if (rows.rows.length === 0) abstainCorrect += 1;
    } else {
      answerableTotal += 1;
      const hit = rows.rows.some(
        (r) => r.document_id === q.expected.documentId && Number(r.line) === Number(q.expected.line),
      );
      if (hit) foundTop3 += 1;
    }

    console.log(
      `${q.id}: ${isAbstain ? (rows.rows.length === 0 ? "ABSTAIN OK" : "ABSTAIN FAIL") : (rows.rows.some((r) => r.document_id === q.expected.documentId && Number(r.line) === Number(q.expected.line)) ? "HIT" : "MISS")} (top=${rows.rows.length})`,
    );
  }
} finally {
  await client.end();
}

const foundRate = answerableTotal ? foundTop3 / answerableTotal : 0;
const abstainRate = abstainTotal ? abstainCorrect / abstainTotal : 0;

console.log("");
console.log(`Found in top-${TOP_K}: ${foundTop3}/${answerableTotal} (${(foundRate * 100).toFixed(1)}%)`);
console.log(`Abstentions correct: ${abstainCorrect}/${abstainTotal} (${(abstainRate * 100).toFixed(1)}%)`);
console.log(`Mode: ${useReal ? "real (Workers AI)" : "deterministic test embedder"}`);
console.log(`Threshold: ${THRESHOLD}`);

const BASELINE_FOUND = 0.8;
const BASELINE_ABSTAIN = 1.0;
let failed = false;
if (foundRate < BASELINE_FOUND) { console.error("FAIL: found-in-top-three below baseline"); failed = true; }
if (abstainRate < BASELINE_ABSTAIN) { console.error("FAIL: abstention below baseline"); failed = true; }
process.exit(failed ? 1 : 0);
