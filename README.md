# Folio — AI Note Taker Workspace

Local-first editorial AI note-taking web app built with **Next.js (App Router)**, **React**, **TypeScript**, **Tailwind CSS**, **Zustand**, and a **PostgreSQL + `pgvector`** schema. Supports customizable HTTPS OpenAI-compatible endpoints and local AI servers (**Ollama**, **LM Studio**, **vLLM**) directly from **Settings**.

## Features Included

- **Three-Pane Editorial Workspace:** Notebooks, tags, Daily Notes, Pinned, Archive, light/dark themes, and `⌘K` Command Palette.
- **Customizable & Local AI Endpoints:** Configure Built-in Engine, OpenAI/OpenRouter, or local Ollama (`http://localhost:11434/v1/chat/completions`) / LM Studio endpoints in **Settings** with server-side connection testing (`/api/ai/test`).
- **Human-in-the-Loop AI:** Granola-style **Enhance** inline authorship diffs, clickable inline citations (`[1]`), customizable **AI Recipes**, and approval-gated **Action Proposals** (Linear/Slack).
- **Networked Knowledge:** Bidirectional `[[wiki-links]]`, incoming **Backlinks**, interactive **Knowledge Graph**, synced **Action Items** (`@owner` + `due:YYYY-MM-DD`), **Speaker Transcript** drawer, and **Version History** snapshots.
- **Database & Local Infra Ready:** Includes `db/schema.sql` (`pgvector` HNSW index, RLS-ready `user_id` tables) and `docker-compose.yml` for PostgreSQL 16 + optional Ollama.

## Run Locally (Windows / macOS / Linux)

```bash
git clone https://github.com/rafael-fu2025/folio-ai-notes.git
cd folio-ai-notes
cp .env.example .env.local
npm install
npm run dev
```

Open `http://localhost:3000`.

### Optional: Start PostgreSQL (`pgvector`) + Local Ollama

```bash
# Postgres 16 + pgvector (auto-loads db/schema.sql)
docker compose up -d db

# Include local Ollama container
docker compose --profile local-ai up -d
```
