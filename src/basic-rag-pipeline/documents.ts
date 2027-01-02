import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

export const wikiDirectory = fileURLToPath(new URL("../docs/wikipedia/", import.meta.url));
export type Article = { title: string; url: string; text: string };
export type Chunk = Article & { chunk: number };

type WikiResponse = {
  error?: { info: string };
  query?: { pages: Array<{
    pageid: number; ns: number; title: string; lastrevid: number; extract?: string;
  }> };
};

// 1. Download plain text once. Use the numeric page ID as a safe, stable filename.
export async function downloadArticles(titles: string[], dir = wikiDirectory) {
  if (!titles.length) throw new Error('Provide page titles, e.g. npm run wiki -- "Pune"');
  await mkdir(dir, { recursive: true });

  for (const [i, title] of titles.entries()) {
    if (!title.trim() || title.includes("|")) throw new Error("Pass each title separately in quotes.");
    if (i > 0) await delay(1000);
    const params = new URLSearchParams({
      action: "query", format: "json", formatversion: "2", redirects: "1",
      prop: "extracts|info", explaintext: "1", titles: title.trim(),
    });
    const response = await fetch(`https://en.wikipedia.org/w/api.php?${params}`, {
      headers: { "User-Agent": "WikipediaRAGExample/1.0 (https://github.com/Sushraj/RAG_pipeline)" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Wikipedia HTTP ${response.status} for "${title}". Try again later.`);
    const data: WikiResponse = await response.json();
    if (data.error) throw new Error(data.error.info);
    const page = data.query?.pages[0];
    if (!page?.pageid || !page.lastrevid || page.ns !== 0 || !page.extract?.trim()) {
      throw new Error(`No article text for "${title}". Check the English Wikipedia page title.`);
    }

    const article: Article = {
      title: page.title,
      url: `https://en.wikipedia.org/w/index.php?oldid=${page.lastrevid}`,
      text: page.extract.trim(),
    };
    const file = join(dir, `${page.pageid}.json`);
    await writeFile(file + ".tmp", JSON.stringify(article, null, 2) + "\n");
    await rename(file + ".tmp", file);
    console.log(`Saved ${page.title} → ${file}`);
  }
}

// 2. Indexing uses local files only. Other folders in src/docs are left alone.
export async function loadArticles(dir = wikiDirectory): Promise<Article[]> {
  await mkdir(dir, { recursive: true });
  const files = (await readdir(dir)).filter(name => name.endsWith(".json")).sort();
  if (!files.length) throw new Error('No articles yet. Run npm run wiki -- "Pune" first.');
  const articles: Article[] = [];
  for (const name of files) {
    const raw = await readFile(join(dir, name), "utf8");
    const article = JSON.parse(raw) as Article;
    if (![article?.title, article?.url, article?.text].every(s => typeof s === "string" && s.trim())) {
      throw new Error(`Invalid ${name}. Expected title, url and text.`);
    }
    articles.push(article);
  }
  return articles;
}

// 3. Overlap preserves some context when a sentence crosses a boundary.
export function splitArticle(article: Article, size = 90, overlap = 15): Chunk[] {
  if (!Number.isInteger(size) || !Number.isInteger(overlap) || overlap < 0 || size <= overlap) {
    throw new Error("Chunk size must be larger than the nonnegative overlap.");
  }
  const words = article.text.replace(/^={2,}\s*(.*?)\s*={2,}$/gm, "$1").match(/\S+/g) ?? [];
  const chunks: Chunk[] = [];
  for (let start = 0; start < words.length; start += size - overlap) {
    const text = words.slice(start, start + size).join(" ");
    chunks.push({ title: article.title, url: article.url, text, chunk: chunks.length + 1 });
    if (start + size >= words.length) break;
  }
  return chunks;
}
