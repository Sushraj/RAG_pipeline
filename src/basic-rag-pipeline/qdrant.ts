import { randomUUID } from "node:crypto";
import { QdrantClient } from "@qdrant/js-client-rest";
import type { Chunk } from "./documents.js";
import { embed, embeddingModel } from "./ollama.js";

export const collection = "wikipedia_rag";
const batchSize = 16;

export function connect(env: NodeJS.ProcessEnv = process.env) {
  // Respect an explicit opt-out from the old local setup.
  if (env.RAG_USE_EXISTING_QDRANT === "false") {
    throw new Error("Remote indexing disabled. Remove RAG_USE_EXISTING_QDRANT=false to use Qdrant Cloud.");
  }
  const url = env.QDRANT_HOST?.trim();
  const apiKey = env.QDRANT_API_KEY?.trim();
  if (!url || !URL.canParse(url) || !url.startsWith("https://")) {
    throw new Error("Set QDRANT_HOST to your HTTPS Qdrant cluster URL in .env.");
  }
  if (!apiKey) throw new Error("Set QDRANT_API_KEY to your database API key in .env.");
  return new QdrantClient({ url, apiKey });
}

function runFilter(run: string) {
  return { must: [{ key: "run", match: { value: run } }] };
}

async function activeRun(db: QdrantClient) {
  const { config } = await db.getCollection(collection);
  if (config.metadata?.embeddingModel !== embeddingModel || config.metadata?.app !== "wiki-rag") {
    throw new Error(`${collection} already exists with a different owner or model. Check your Qdrant host.`);
  }
  const run = config.metadata.activeRun;
  return typeof run === "string" ? run : undefined;
}

// 5. Store numbers as the vector and human-readable source data as the payload.
async function storeBatches(db: QdrantClient, chunks: Chunk[], run: string, exists: boolean) {
  for (let start = 0; start < chunks.length; start += batchSize) {
    const batch = chunks.slice(start, start + batchSize);
    const vectors = await embed(batch.map(c => `${c.title}\n${c.text}`));
    if (start === 0) {
      const size = vectors[0].length;
      console.log(`Embedding model: ${embeddingModel} (${size} dimensions)`);
      if (!exists) {
        await db.createCollection(collection, {
          vectors: { size, distance: "Cosine" },
          metadata: { app: "wiki-rag", embeddingModel },
        });
      }
      // Some Qdrant deployments require an index for filtering.
      await db.createPayloadIndex(collection, { field_name: "run", field_schema: "keyword", wait: true });
    }

    const points = batch.map((chunk, i) => ({
      id: randomUUID(), vector: vectors[i], payload: { ...chunk, run },
    }));
    await db.upsert(collection, { wait: true, points });
    console.log(`Stored ${start + batch.length}/${chunks.length} chunks`);
  }
}

export async function indexChunks(db: QdrantClient, chunks: Chunk[]) {
  if (!chunks.length) throw new Error("No text to index.");
  const { exists } = await db.collectionExists(collection);
  const previous = exists ? await activeRun(db) : undefined;
  const run = randomUUID();

  try {
    await storeBatches(db, chunks, run, exists);
  } catch (error) {
    // Only discard this attempt. A network outage can also prevent cleanup.
    await db.delete(collection, { filter: runFilter(run), wait: true }).catch(() => {});
    throw error;
  }

  // Readers switch only when every batch is stored. An interrupted build stays invisible.
  const published = await db.updateCollection(collection, { metadata: { activeRun: run } });
  if (!published) throw new Error("Qdrant did not confirm the new index.");
  if (previous) {
    await db.delete(collection, { filter: runFilter(previous), wait: true }).catch(() => {
      console.warn("New index is active, but Qdrant could not remove the previous points.");
    });
  }
}

// 7. Embed the question once, then ask Qdrant for the nearest passages.
export async function retrieve(db: QdrantClient, question: string, minScore = 0.35) {
  const { exists } = await db.collectionExists(collection);
  const run = exists && await activeRun(db);
  if (!run) throw new Error("No completed Wikipedia index. Run npm run index first.");
  const [query] = await embed([question]);
  const { points } = await db.query(collection, {
    query, limit: 4, score_threshold: minScore,
    filter: runFilter(run), with_payload: true, with_vector: false,
  });
  return points.map(({ payload, score }) => {
    const { title, url, chunk, text } = payload ?? {};
    if (typeof title !== "string" || typeof url !== "string" ||
        typeof chunk !== "number" || typeof text !== "string") {
      throw new Error("Unexpected point payload. Check the Wikipedia index.");
    }
    return { title, url, chunk, text, score };
  });
}
