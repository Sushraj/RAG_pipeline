import { config } from "dotenv";
import { downloadArticles, loadArticles, splitArticle } from "./documents.js";
import { answer, noAnswer } from "./ollama.js";
import { collection, connect, indexChunks, retrieve } from "./qdrant.js";

config({ quiet: true });

async function main() {
  const [command, ...args] = process.argv.slice(2);

  if (command === "wiki") {
    await downloadArticles(args);
    return;
  }
  if (command === "index") {
    const articles = await loadArticles();
    const chunks = articles.flatMap(article => splitArticle(article));
    console.log(`Loaded ${articles.length} articles → ${chunks.length} chunks`);
    await indexChunks(connect(), chunks);
    console.log(`Ready to search ${collection}.`);
    return;
  }

  const question = args.join(" ").trim();
  if (!["search", "ask"].includes(command) || !question) {
    throw new Error('Usage: npm run search -- "question" or npm run ask -- "question"');
  }
  const minScore = Number(process.env.RAG_MIN_SCORE || "0.35");
  if (!Number.isFinite(minScore) || minScore < -1 || minScore > 1) {
    throw new Error("RAG_MIN_SCORE must be between -1 and 1.");
  }
  const matches = await retrieve(connect(), question, minScore);
  if (!matches.length) {
    console.log(noAnswer);
    return;
  }
  if (command === "ask") {
    console.log(await answer(question, matches));
  }
  console.log("\nRetrieved passages:");
  matches.forEach(({ title, url, chunk, text, score }, i) => {
    console.log(`[${i + 1}] ${title} · chunk ${chunk} · cosine ${score.toFixed(3)}\n    ${url}`);
    if (command === "search") console.log(`    ${text}\n`);
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Error: ${message}`);
  if (/fetch failed|ECONNREFUSED/i.test(message)) {
    console.error("Check the network for Wikipedia, or run docker compose ps for the local services.");
  }
  process.exitCode = 1;
});
