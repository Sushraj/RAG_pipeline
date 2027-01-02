# Wikipedia RAG with Qdrant Cloud and local Ollama

Download English Wikipedia articles, save them locally and ask questions about them. Ollama runs on your computer and handles both embeddings and answer generation. The pipeline stores passages, source links and vectors in your existing Qdrant cluster. Search sends the question vector to Qdrant and passes the retrieved passages and original question to local Ollama.

## Try it in PowerShell

Install [Node.js](https://nodejs.org/en/download) and [Ollama for Windows](https://ollama.com/download/windows). Start Ollama, then open a new PowerShell terminal in the repository root. No Docker installation is needed.

If you already have `QDRANT_HOST` and `QDRANT_API_KEY` in `.env` for the demo, keep them. For a new checkout, copy [.env.example](.env.example) to `.env` and set the HTTPS cluster endpoint and database API key. Keep the key out of Git. The old `RAG_USE_EXISTING_QDRANT=true` flag is optional. An explicit `false` blocks the connection.

Run the following once to install dependencies, pull both local models and check the services.

```powershell
npm ci
npm run setup:local
npm run check:services
```

Download and index the articles, then try a search and an answer. Skip the `wiki` command if you already have the articles in `src/docs/wikipedia/`.

```powershell
npm run wiki -- "Retrieval-augmented generation" "Vector database" "Pune"
npm run index
npm run search -- "What type of data is stored in a vector database?"
npm run ask -- "What type of data is stored in a vector database?"
```

Indexing, searching and answering require an internet connection to Qdrant. Keep Ollama running on `127.0.0.1:11434`.

- `search` prints the passages in order, with a cosine similarity score, chunk number and source link. Look at the first passage and check whether it contains the answer.
- `ask` runs the same search, sends the passages and question to a chat model, and prints the answer with the retrieved sources. Follow the links to check the model's claims. A high score measures similarity, not factual accuracy.
- Open your cluster dashboard and choose `wikipedia_rag` under **Collections**. Inspect a point to see its numeric vector and its text payload. The original `src/qdrant-demo` scripts still use their own `items` collection.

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
  C --> D[Local MiniLM document embeddings]
  D --> E[(Qdrant Cloud)]
  F[Question] --> G[Local MiniLM question embedding]
  G -->|search| E
  E --> H[Top matching passages]
  H -->|ask| I[Local Qwen]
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

Qdrant keeps the index when you close Ollama. After restarting Ollama, you can run `npm run ask` directly. Reindex when the articles or chunking change.

## Optional settings

Add these settings to `.env` if you want to override the defaults.

| Setting | Default | Purpose |
| --- | --- | --- |
| `RAG_MIN_SCORE` | `0.35` | Accept a cosine score from −1 to 1. Lower it if relevant passages are missing. Raise it if too many unrelated passages appear. |
| `RAG_CHAT_MODEL` | `qwen2.5:1.5b` | Use another downloaded Ollama chat model. Changing only this model does not require rebuilding vectors. |

The cluster must support collection metadata. The key needs permission to create and update `wikipedia_rag`, maintain a payload index and read, write and delete points in that collection. The pipeline refuses to reuse a collection with a different application or embedding model.

## Troubleshooting

- **Cannot connect.** Run `npm run check:services` to check Qdrant access and both local models without writing any points. For Qdrant errors, check the cluster status, endpoint and database API key.
- **Ollama is unavailable.** Start the Windows app or run `ollama serve` in a separate terminal. Check `ollama list` and run `npm run setup:local` if a default model is missing. If you changed `RAG_CHAT_MODEL`, pull that model separately.
- **No answer or an incorrect answer.** Run `npm run search` with the same question. Check the retrieved text, use the full article title or add a more relevant article and reindex. A small local model may overlook evidence or omit inline citations. The CLI always lists retrieved sources when matches exist.
- **Input exceeds the embedding model's context.** Shorten the question or reduce the chunk size in `splitArticle` and reindex. The embedder rejects oversized input to avoid silently dropping text.

## Check the code

```powershell
npm run typecheck
npm test
```

The automated tests use local fixtures and simulated API responses. They need no running services. For a live check, use the PowerShell example at the top.

## API references

[MediaWiki extracts](https://www.mediawiki.org/wiki/Extension:TextExtracts) · [Ollama embeddings](https://docs.ollama.com/api/embed) · [Ollama chat](https://docs.ollama.com/api/chat) · [Qdrant Cloud](https://cloud.qdrant.io/)
