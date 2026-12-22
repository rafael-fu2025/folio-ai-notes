# Folio — AI Note Taker Workspace

Local-first editorial AI note-taking web app built with **Next.js (App Router)**, **React**, **TypeScript**, **Tailwind CSS**, **Zustand**, and **PostgreSQL + `pgvector`**. The AI provider is configured centrally by a workspace admin (local servers like **Ollama**, **LM Studio**, **vLLM**, or any OpenAI-compatible HTTPS endpoint such as OpenAI/OpenRouter).

## Features Included

- **Three-Pane Editorial Workspace:** Notebooks, tags, Daily Notes, Pinned, Archive, light/dark themes, mobile note list, and a `⌘K` Command Palette.
- **Centrally Managed AI Endpoints:** Admins configure the provider, endpoint, model, keys (with backup-key failover), and system prompt in the **Admin Console** (`/admin`). Regular accounts never see endpoint URLs or API keys. Admins can test connections and fetch available models server-side.
- **Human-in-the-Loop AI:** Granola-style **Enhance** additions, clickable inline citations (`[1]`), customizable **AI Recipes**, briefs with layout styles, quick transforms (summarize, tasks, tighten, grammar, tone, translate, custom), and approval-gated **Action Proposals** (draft Email/Slack/Calendar/Ticket text for you to copy/send).
- **Agentic AI Assistant:** The chat assistant can call workspace tools in a multi-step loop (search notes, read notes, list notebooks/tasks/calendar/flashcards, workspace overview, plus explicitly requested writes like creating notes, appending content, creating/updating/deleting/opening calendar events, and adding flashcards). Calendar events can be opened directly in the Calendar view from chat (event detail dialog with edit/delete), tool steps and reasoning are streamed live with the answer, and the chat composer supports voice dictation via a microphone button next to Send.
- **Gemini Live Transcription:** Streaming **Gemini Live** (`gemini-transcribe-live-1`, with multi-API-key failover and automatic spoken-language detection) powers live note transcription and chat voice input. The transcription model, keys, and custom vocabulary are configured only in the Admin Console and are not exposed in the workspace UI.
- **Approval-Gated Transcript Correction:** **Fix transcript** in the Transcript drawer asks the AI to find mis-transcribed words using the whole note as context, then shows a review dialog with original vs. corrected text (changed words highlighted, editable). Nothing changes until you approve — you can untick rows and only approved corrections replace the original segments.
- **Networked Knowledge:** Bidirectional `[[wiki-links]]`, incoming **Backlinks**, interactive **Knowledge Graph**, synced **Action Items** (`@owner` + `due:YYYY-MM-DD`), **Speaker Transcript** drawer with live Gemini transcription, and **Version History** snapshots.
- **Study & Planning:** Spaced-repetition flashcards, auto-generated quizzes, a study tutor, audio overview (browser speech synthesis), month calendar with ICS import, table/Kanban database views, and persisted whiteboard boards.
- **Database & Local Infra:** PostgreSQL 16 + `pgvector`, versioned runtime migrations, and `docker-compose.yml` for PostgreSQL + optional Ollama.

## Run Locally (Windows / macOS / Linux)

```bash
git clone https://github.com/rafael-fu2025/folio-ai-notes.git
cd folio-ai-notes
cp .env.example .env.local
npm install
docker compose up -d db      # PostgreSQL 16 + pgvector
npm run dev
```

Open `http://localhost:3000`.

### Local single-user mode vs. accounts

Authentication is **secure by default**: APIs return `401` and `/admin` redirects unless you are signed in.

- To use the workspace without creating an account on your own machine, set `FOLIO_LOCAL_MODE=true` in `.env.local` and open the app via `http://localhost:3000` (loopback only, no proxy forwarding headers). Anonymous requests from loopback then act as the built-in **Local Owner**.
- Otherwise, register an account on the sign-in screen. The first registered user becomes the workspace **owner**; admins can manage users, roles, and tiers in `/admin`.
- Set `FOLIO_ALLOW_REGISTRATION=false` to disable public self-registration.

### Required configuration

- `DATABASE_URL` — PostgreSQL connection string (required).
- `FOLIO_ENCRYPTION_KEY` — **required in production**; encrypts AI provider API keys at rest (AES-256-GCM). In development it falls back to a key derived from `DATABASE_URL` with a warning. Generate one with `openssl rand -hex 32`.
- Optional: `DATABASE_SSL`, `FOLIO_DB_POOL_MAX`, `FOLIO_LOCAL_MODE`, `FOLIO_ALLOW_REGISTRATION`, `FOLIO_ADMIN_EMAIL`, `FOLIO_COOKIE_SECURE`, `FOLIO_USER_ID`, `FOLIO_EMBEDDING_MODEL`, `FOLIO_WHISPER_MODEL`, `FOLIO_RAG_MIN_SIMILARITY`.

### Optional: Local Ollama

```bash
docker compose --profile local-ai up -d
```

Then in the Admin Console choose the Ollama preset (`http://localhost:11434/v1/chat/completions`, model `llama3.2`).

### Gemini Live transcription (required for live transcription and voice input)

Open **Admin Console → Transcription** and paste a Gemini API key from Google AI Studio (and optionally one or more backup keys on separate lines). Keys are encrypted at rest (AES-256-GCM) and never sent to browsers — the server mints short-lived ephemeral tokens per session and fails over across keys when one is rate-limited or rejected. **Gemini Live** (`gemini-transcribe-live-1`) is the only transcription engine and powers live note recording and chat voice input; it detects the spoken language automatically (Tagalog/Taglish/English, etc.). Set an optional custom vocabulary (product names, jargon) to improve recognition. The transcription model is configured only in the Admin Console and is not shown in the workspace UI. Without a key, live transcription and chat voice input are disabled.

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Start the Next.js dev server |
| `npm run build` / `npm start` | Production build and serve |
| `npm run typecheck` | TypeScript check |
| `npm run lint` | ESLint (Next.js config) |
| `npm test` | Vitest unit tests (integration tests run when `DATABASE_URL` is set) |
| `npm run test:e2e` | Playwright end-to-end tests (needs a test DB + running app) |

## Notes & limitations

- Database schema changes are applied automatically by versioned migrations in `src/lib/migrations.ts` (tracked in `schema_migrations`). `db/schema.sql` mirrors the final schema for reference/manual setup.
- AI features use one global provider configuration managed by admins. Private (privacy-locked) notes are excluded from AI requests and retrieval server-side.
- The agentic chat assistant requires an OpenAI-compatible chat endpoint with function/tool-calling support for tool use; models without tool calling still answer in plain single-shot mode (the request also supports `agentic: false`).
- Chat voice input and live note transcription both use Gemini Live, which requires a Gemini API key configured in the Admin Console. There is no offline/browser fallback engine.
- Action Proposals only draft text — approving copies it to your clipboard; nothing is sent to Slack/Linear/Email automatically.
- Realtime sync uses Server-Sent Events with an in-process bus plus PostgreSQL `LISTEN/NOTIFY` for multi-instance deployments.
