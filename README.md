# Wikipedia RAG with Node.js, TypeScript and Qdrant

Download English Wikipedia articles, save them locally and ask questions about them. The example uses Ollama for both embeddings and answer generation. The default setup needs no API key.

## Try it in PowerShell

Install [Node.js 24 LTS](https://nodejs.org/en/download) and [Docker Desktop](https://www.docker.com/products/docker-desktop/). Start Docker Desktop with Linux containers. Open the repository root in VS Code and run the following commands in its terminal.

```powershell
npm ci
npm run setup:local
npm run wiki -- "Retrieval-augmented generation" "Vector database" "Pune"
npm run index
npm run search -- "What type of data is stored in a vector database?"
npm run ask -- "What type of data is stored in a vector database?"
```

The first setup downloads the Docker images and two models. Allow several GB of disk space. The Wikipedia download needs internet access. After those downloads, indexing, searching and answering run locally.

- `search` prints the passages in order, with a cosine similarity score, chunk number and source link. Look at the first passage and check whether it contains the answer.
- `ask` runs the same search, sends the passages and question to a chat model, and prints the answer with the retrieved sources. Follow the links to check the model's claims. A high score measures similarity, not factual accuracy.
- Open the [Qdrant dashboard](http://127.0.0.1:6333/dashboard) and choose `wikipedia_rag` under **Collections**. Inspect a point to see its numeric vector and its text payload. The original `src/qdrant-demo` scripts still use their own `items` collection.

Try another question without downloading or indexing again.

```powershell
npm run ask -- "In which Indian state is Pune located?"
```

## Follow the code

Start at [index.ts](src/basic-rag-pipeline/index.ts). Each npm command selects one path through the pipeline.

```mermaid
flowchart TD
  A[Wikipedia articles] -->|wiki| B[Local JSON files]
  B -->|index| C[Overlapping chunks]
  C --> D[MiniLM document embeddings]
  D --> E[(Qdrant)]
  F[Question] --> G[MiniLM question embedding]
  G -->|search| E
  E --> H[Top matching passages]
  H -->|ask| I[Qwen]
  F --> I
  I --> J[Answer with source links]
```

| Step | Code | What happens |
| --- | --- | --- |
| 1. Create the knowledge base | [downloadArticles](src/basic-rag-pipeline/documents.ts) | Fetch one plain-text extract per title through the MediaWiki API. Store the article title, revision URL and text in `src/docs/wikipedia/<pageid>.json`. |
| 2. Load documents | `loadArticles` | Read the saved JSON files from disk. No Wikipedia request is made here. |
| 3. Split documents | `splitArticle` | Each chunk contains up to 90 words. Adjacent chunks share 15 words to retain context near a split. |
| 4. Embed chunks | [embed](src/basic-rag-pipeline/ollama.ts) | Ollama converts each title and passage into a vector with `all-minilm`. The tested model produced 384 numbers per vector. |
| 5. Store vectors | [indexChunks](src/basic-rag-pipeline/qdrant.ts) | Qdrant stores the vectors and payloads in batches of 16. The first vector determines the collection's dimension. |
| 6. Embed a question | `embed` | Use the same model as step 4 so the vectors can be compared. |
| 7. Retrieve | `retrieve` | Ask Qdrant for up to four passages with cosine similarity of at least 0.35 by default. |
| 8. Generate | `answer` | Send the question and numbered passages to `qwen2.5:1.5b`. If no passage qualifies, skip generation and report that no answer was found. |

## Update the knowledge base

Use exact English page titles. Quote each title separately. For example, add two articles and rebuild the index.

```powershell
npm run wiki -- "Machine learning" "Artificial intelligence"
npm run index
npm run ask -- "How does machine learning relate to artificial intelligence?"
```

Downloading the same page again refreshes its local file. To remove an article, remove its JSON file and reindex the remaining files. An empty directory is rejected to protect the last working index.

The index command processes **all saved articles**. Run one index job at a time. Qdrant tags each batch with a run ID. Queries use the last completed run until every new batch has been stored. After switching to the new run, the script removes the previous run's points. If the process is killed, partially written points may remain on disk but are excluded from retrieval.

Article files are ignored by Git. Wikipedia text belongs to its contributors. The revision links preserve attribution and access to page history. Review [Wikipedia's reuse terms](https://en.wikipedia.org/wiki/Wikipedia:Reusing_Wikipedia_content) before redistributing downloaded text.

## Stop and restart

```powershell
docker compose stop
docker compose up -d --wait
```

Docker keeps the Qdrant data and Ollama models in named volumes. Once restarted, run `npm run ask` with a question. Reindex only when the local articles or chunking change.

## Optional settings

No `.env` changes are needed for local use. To customise the example, add only the settings you need to your ignored `.env` file.

| Setting | Default | Purpose |
| --- | --- | --- |
| `RAG_MIN_SCORE` | `0.35` | Accept a cosine score from −1 to 1. Lower it if relevant passages are missing. Raise it if too many unrelated passages appear. |
| `RAG_CHAT_MODEL` | `qwen2.5:1.5b` | Use another downloaded Ollama chat model. Changing only this model does not require rebuilding vectors. |
| `RAG_USE_EXISTING_QDRANT` | `false` | Set to `true` to opt into the demo's `QDRANT_HOST` and optional `QDRANT_API_KEY`. With a remote host, text payloads and vectors are sent there. |

When using an existing Qdrant instance, use a compatible server with collection metadata support and permission to create a collection, maintain a payload index and write points. The local setup uses Qdrant 1.21.0. The new code reserves `wikipedia_rag` and refuses to reuse a collection with a different application or embedding model.

## Troubleshooting

- **Ollama is already running on Windows.** Keep it running on port 11434. Instead of `npm run setup:local`, run `docker compose up -d qdrant`, then `ollama pull all-minilm` and `ollama pull qwen2.5:1.5b` in PowerShell.
- **Cannot connect.** Check `docker compose ps` and `docker compose logs --tail 30`. The default ports are 6333 for Qdrant and 11434 for Ollama. Only one service can bind to each port.
- **No answer or an incorrect answer.** Run `npm run search` with the same question. Check the retrieved text, use the full article title or add a more relevant article and reindex. A small local model may overlook evidence or omit inline citations. The CLI always lists retrieved sources when matches exist.
- **Input exceeds the embedding model's context.** Shorten the question or reduce the chunk size in `splitArticle` and reindex. The embedder rejects oversized input to avoid silently dropping text.

## Check the code

```powershell
npm run typecheck
npm test
```

The automated tests use local fixtures and simulated API responses. They need no running services. For a live check, use the PowerShell example at the top.

## API references

[MediaWiki extracts](https://www.mediawiki.org/wiki/Extension:TextExtracts) · [Ollama embeddings](https://docs.ollama.com/api/embed) · [Ollama chat](https://docs.ollama.com/api/chat) · [Qdrant local quickstart](https://qdrant.tech/documentation/quickstart/)
