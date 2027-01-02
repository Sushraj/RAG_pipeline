import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { QdrantClient } from "@qdrant/js-client-rest";
import { downloadArticles, loadArticles, splitArticle } from "./documents.js";
import { answer, embed, embeddingModel, noAnswer } from "./ollama.js";
import { connect, indexChunks, retrieve } from "./qdrant.js";

const article = {
  title: "Example", url: "https://en.wikipedia.org/w/index.php?oldid=123",
  text: "one two three four five six seven",
};
const active = { app: "wiki-rag", embeddingModel, activeRun: "original" };

test("missing or insecure Qdrant settings fail before sending the key", () => {
  assert.throws(() => connect({}), /QDRANT_HOST/);
  assert.throws(() => connect({ QDRANT_HOST: "http://example.org", QDRANT_API_KEY: "test" }), /HTTPS/);
  assert.throws(() => connect({ QDRANT_HOST: "https://example.org" }), /QDRANT_API_KEY/);
  assert.throws(() => connect({ RAG_USE_EXISTING_QDRANT: "false" }), /disabled/);
});

test("the pipeline connects to the configured cluster without an opt-in flag", async t => {
  const request = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).origin, "https://example.org:6333");
    assert.equal(new Headers(init.headers).get("api-key"), "test-key");
    return Response.json({ version: "1.21.0", result: { exists: true } });
  });
  const db = connect({ QDRANT_HOST: "https://example.org", QDRANT_API_KEY: "test-key" });
  assert.deepEqual(await db.collectionExists("wikipedia_rag"), { exists: true });
  assert.ok(request.mock.callCount() > 0);
});

test("download and load the local article with the exact revision link", async t => {
  const dir = await mkdtemp(join(tmpdir(), "wiki-rag-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  await assert.rejects(loadArticles(dir), /No articles/);
  t.mock.method(globalThis, "fetch", async () => Response.json({
    query: { pages: [{ title: article.title, pageid: 7, ns: 0, lastrevid: 123, extract: article.text }] },
  }));
  await downloadArticles(["Example"], dir);
  assert.deepEqual(await loadArticles(dir), [article]);
});

test("chunking overlaps words, keeps provenance and skips a redundant tail", () => {
  assert.deepEqual(splitArticle(article, 4, 1), [
    { ...article, text: "one two three four", chunk: 1 },
    { ...article, text: "four five six seven", chunk: 2 },
  ]);
  assert.deepEqual(splitArticle({ ...article, text: "  " }), []);
  assert.throws(() => splitArticle(article, 4, 4), /overlap/);
});

test("a missing embedding cannot silently shift chunk-to-vector mappings", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ embeddings: [[1, 0]] }));
  await assert.rejects(embed(["a", "b"]), /invalid or missing embeddings/);
});

test("an incomplete rebuild never publishes its points or deletes the working run", async t => {
  const db = new QdrantClient({ checkCompatibility: false });
  t.mock.method(db, "collectionExists", async () => ({ exists: true }));
  t.mock.method(db, "getCollection", async () => ({ config: { metadata: active } }));
  t.mock.method(db, "createPayloadIndex", async () => {});
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const { input, model } = JSON.parse(String(options.body));
    assert.equal(model, embeddingModel);
    return Response.json({ embeddings: input.map(() => [1, 0]) });
  });
  let attempts = 0;
  let failedRun = "";
  type Batch = { points: { payload: { run: string } }[] };
  t.mock.method(db, "upsert", async (_name: string, { points }: Batch) => {
    failedRun = points[0].payload.run;
    if (++attempts === 2) throw new Error("second batch failed");
  });
  const update = t.mock.method(db, "updateCollection", async () => true);
  const remove = t.mock.method(db, "delete", async () => {});
  const chunks = Array.from({ length: 17 }, (_, i) => ({ ...article, chunk: i + 1 }));
  await assert.rejects(indexChunks(db, chunks), /second batch failed/);
  assert.equal(update.mock.callCount(), 0);
  assert.notEqual(failedRun, active.activeRun);
  assert.deepEqual(remove.mock.calls[0].arguments[1], {
    filter: { must: [{ key: "run", match: { value: failedRun } }] }, wait: true,
  });
});

test("search embeds the question, filters by run and sends evidence to chat", async t => {
  const db = new QdrantClient({ checkCompatibility: false });
  t.mock.method(db, "collectionExists", async () => ({ exists: true }));
  t.mock.method(db, "getCollection", async () => ({ config: { metadata: active } }));
  const query = t.mock.method(db, "query", async () => ({
    points: [{ payload: { ...article, chunk: 1 }, score: 0.75 }],
  }));
  const question = "Which words are listed?";
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(new URL(url).origin, "http://127.0.0.1:11434");
    assert.equal(new Headers(options.headers).has("api-key"), false);
    const body = JSON.parse(String(options.body));
    if (url.endsWith("/embed")) {
      assert.equal(body.model, embeddingModel);
      assert.deepEqual(body.input, [question]);
      return Response.json({ embeddings: [[1, 0]] });
    }
    assert.ok(url.endsWith("/chat"));
    assert.ok(body.messages[1].content.includes(question));
    assert.ok(body.messages[1].content.includes(article.text));
    return Response.json({ message: { content: "Example answer [1]" } });
  });
  const matches = await retrieve(db, question);
  assert.deepEqual(query.mock.calls[0].arguments[1], {
    query: [1, 0], limit: 4, score_threshold: 0.35, with_payload: true, with_vector: false,
    filter: { must: [{ key: "run", match: { value: active.activeRun } }] },
  });
  assert.equal(await answer(question, matches), "Example answer [1]");
});

test("no evidence skips the chat model", async t => {
  const request = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected"); });
  assert.equal(await answer("Unknown?", []), noAnswer);
  assert.equal(request.mock.callCount(), 0);
});
