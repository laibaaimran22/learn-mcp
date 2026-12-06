import { env } from "cloudflare:workers";

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

declare global {
  const __TEST_EMBEDDER__: boolean | undefined;
}

function useTestEmbedder(): boolean {
  try {
    return typeof __TEST_EMBEDDER__ !== "undefined" && __TEST_EMBEDDER__ === true;
  } catch {
    return false;
  }
}

/** Deterministic pseudo-random generator seeded by a 32-bit integer. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function hashText(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Deterministic 1024-dim unit vector derived from the text. */
export function deterministicEmbedding(text: string): number[] {
  const rng = seededRandom(hashText(text.trim().toLowerCase()));
  const vector = new Array<number>(EMBEDDING_DIMENSIONS);
  let norm = 0;
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) {
    // Map to [-1, 1].
    const v = rng() * 2 - 1;
    vector[i] = v;
    norm += v * v;
  }
  const scale = 1 / Math.sqrt(norm || 1);
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) {
    vector[i] *= scale;
  }
  return vector;
}

function deterministicEmbeddings(texts: string[]): number[][] {
  return texts.map((t) => deterministicEmbedding(t));
}

interface AiRunResult {
  data?: number[][];
  shape?: number[];
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];

  if (useTestEmbedder()) {
    return deterministicEmbeddings(texts);
  }

  const result = (await env.AI.run(EMBEDDING_MODEL, { text: texts })) as AiRunResult;
  const data = result?.data;
  if (!Array.isArray(data) || data.length !== texts.length) {
    throw new Error("Workers AI returned an unexpected embedding shape.");
  }
  for (const vector of data) {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `Embedding dimension mismatch: expected ${EMBEDDING_DIMENSIONS}, got ${vector?.length ?? 0}.`,
      );
    }
  }
  return data;
}

export async function embedText(text: string): Promise<number[]> {
  const [vector] = await embedTexts([text]);
  return vector;
}

/** Format a JS number array as a pgvector literal: '[0.1,0.2,...]'. */
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}
