import { readFile, readdir } from "node:fs/promises";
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

const token = process.env.WORKERS_AI_API_TOKEN;
if (!token?.trim()) {
  throw new Error("WORKERS_AI_API_TOKEN is required to embed passages.");
}

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!accountId?.trim()) {
  throw new Error("CLOUDFLARE_ACCOUNT_ID is required to call Workers AI.");
}

const MODEL = "@cf/baai/bge-m3";
const DIMENSIONS = 1024;

async function embedBatch(texts) {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${MODEL}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: texts }),
    },
  );
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Workers AI embedding failed (${response.status}): ${body}`);
  }
  const json = await response.json();
  const data = json?.result?.data ?? json?.data;
  if (!Array.isArray(data) || data.length !== texts.length) {
    throw new Error("Workers AI returned an unexpected embedding shape.");
  }
  for (const vector of data) {
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS) {
      throw new Error(
        `Embedding dimension mismatch: expected ${DIMENSIONS}, got ${vector?.length ?? 0}.`,
      );
    }
  }
  return data;
}

function splitPassages(markdown) {
  const passages = [];
  const lines = markdown.split(/\r?\n/);
  lines.forEach((raw, index) => {
    const trimmed = raw.trim();
    const match = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (match) {
      passages.push({ line: index + 1, text: match[1].trim() });
    }
  });
  return passages;
}

const client = new Client({ connectionString });
await client.connect();

try {
  await client.query("BEGIN");
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('learn-mcp-step-08:embed', 0))",
  );

  const orgs = await client.query(
    "SELECT DISTINCT org_id FROM public.products ORDER BY org_id",
  );

  for (const { org_id: orgId } of orgs.rows) {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

    // Embed product descriptions (idempotent: re-embeds every run).
    const products = await client.query(
      "SELECT product_id, description FROM public.products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id",
      [orgId],
    );
    const productTexts = products.rows.map((p) => String(p.description));
    if (productTexts.length > 0) {
      const productEmbeddings = await embedBatch(productTexts);
      for (let i = 0; i < products.rows.length; i++) {
        await client.query(
          "UPDATE public.products SET description_embedding = $1::vector WHERE org_id = $2 AND product_id = $3",
          [`[${productEmbeddings[i].join(",")}]`, orgId, products.rows[i].product_id],
        );
      }
      console.log(`Embedded ${productTexts.length} product descriptions for ${orgId}.`);
    }

    let markdown;
    try {
      markdown = await readFile(new URL(`../policies/${orgId}.md`, import.meta.url), "utf8");
    } catch {
      console.log(`No policy file for ${orgId}; skipping.`);
      continue;
    }

    const passages = splitPassages(markdown);
    if (passages.length === 0) {
      console.log(`No numbered rules found for ${orgId}; skipping.`);
      continue;
    }

    const documentId = `sales-policy-${orgId}`;
    const title = `Sales Policy — ${orgId}`;

    // Replace any previous version of this document.
    await client.query(
      "DELETE FROM public.policy_passages WHERE org_id = $1 AND document_id = $2",
      [orgId, documentId],
    );
    await client.query(
      `INSERT INTO public.policy_documents (id, org_id, title, content, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (id) DO UPDATE
         SET title = EXCLUDED.title, content = EXCLUDED.content, updated_at = now()`,
      [documentId, orgId, title, markdown],
    );

    const embeddings = await embedBatch(passages.map((p) => p.text));
    for (let i = 0; i < passages.length; i++) {
      const passageId = `${documentId}:p${i + 1}`;
      await client.query(
        `INSERT INTO public.policy_passages (id, org_id, document_id, line, content, embedding)
         VALUES ($1, $2, $3, $4, $5, $6::vector)`,
        [passageId, orgId, documentId, passages[i].line, passages[i].text, `[${embeddings[i].join(",")}]`],
      );
    }

    console.log(`Embedded ${passages.length} passages for ${orgId}.`);
  }

  await client.query("COMMIT");
  console.log("Embed complete.");
} catch (error) {
  try {
    await client.query("ROLLBACK");
  } catch {
    // ignore
  }
  throw error;
} finally {
  await client.end();
}
