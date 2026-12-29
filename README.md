# Folio — AI Note Taker Workspace

Local-first editorial AI note-taking web app built with **Next.js (App Router)**, **React**, **TypeScript**, **Tailwind CSS**, **Zustand**, and **PostgreSQL + `pgvector`**. The AI provider is configured centrally by a workspace admin (local servers like **Ollama**, **LM Studio**, **vLLM**, or any OpenAI-compatible HTTPS endpoint such as OpenAI/OpenRouter).

## Features Included

- **Three-Pane Editorial Workspace:** Notebooks, tags, Daily Notes, Pinned, Archive, light/dark themes, mobile note list, and a `⌘K` Command Palette.
- **Centrally Managed AI Endpoints:** Admins configure the provider, endpoint, model, keys (with backup-key failover), and system prompt in the **Admin Console** (`/admin`). Regular accounts never see endpoint URLs or API keys. Admins can test connections and fetch available models server-side.
- **Human-in-the-Loop AI:** Granola-style **Enhance** additions, clickable inline citations (`[1]`), customizable **AI Recipes**, briefs with layout styles, quick transforms (summarize, tasks, tighten, grammar, tone, translate, custom), and approval-gated **Action Proposals** (draft Email/Slack/Calendar/Ticket text for you to copy/send).
- **Agentic AI Assistant:** The chat assistant can call workspace tools in a multi-step loop (search notes, read notes, list notebooks/tasks/calendar/flashcards, workspace overview, plus explicitly requested writes like creating notes, appending content, creating/updating/deleting/opening calendar events, and adding flashcards). **Destructive and overwriting writes** (`delete_note`, `replace_note_content`, `update_note`, `delete_calendar_event`, `update_calendar_event`) are **approval-gated**: the model's proposed call is stored server-side with its exact arguments and nothing runs until you click Approve in the tool steps; set `FOLIO_AGENT_WRITE_APPROVAL=all` to gate every write tool, or `off` to disable (not recommended). Calendar events can be opened directly in the Calendar view from chat (event detail dialog with edit/delete), tool steps and reasoning are streamed live with the answer, and the chat composer supports voice dictation via a microphone button next to Send. **Web search** (`web_search`, `fetch_web_page`) is powered by **Serper** and offered only when a Serper API key is configured in **Admin Console → Web Search** (or the `SERPER_API_KEY` environment variable); cited web results appear as clickable source chips that open the page.
- **Notebook-Scoped AI Chats:** Each notebook (and **Unfiled**) has its own AI conversation, plus one workspace-level **All notebooks** chat. Opening a notebook switches the assistant to its chat; inside a notebook chat the assistant searches only that notebook by default (switchable per message), and its tools create and list notes in that notebook unless asked otherwise. Answers keep streaming in the background if you switch notebooks, and deleting a notebook keeps its chat under **Previous chats** until you delete it.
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
- Otherwise, register an account on the sign-in screen. In non-production environments the first registered user becomes the workspace **owner**; admins can manage users, roles, and tiers in `/admin`.
- Public self-registration is opt-in: set `FOLIO_ALLOW_REGISTRATION=true` to enable it (when unset it is disabled in production). In production, the first registrant only becomes owner if they supply the configured `FOLIO_BOOTSTRAP_TOKEN` (at least 16 characters) or their email matches `FOLIO_ADMIN_EMAIL`; otherwise the account is created as a regular member and an admin can promote it.

### Required configuration

- `DATABASE_URL` — PostgreSQL connection string (required).
- `FOLIO_ENCRYPTION_KEY` — **required in production**; encrypts AI provider API keys at rest (AES-256-GCM). In development it falls back to a key derived from `DATABASE_URL` with a warning. Generate one with `openssl rand -hex 32`.
- Optional: `DATABASE_SSL`, `FOLIO_DB_POOL_MAX`, `FOLIO_LOCAL_MODE`, `FOLIO_ALLOW_REGISTRATION`, `FOLIO_BOOTSTRAP_TOKEN`, `FOLIO_ADMIN_EMAIL`, `FOLIO_COOKIE_SECURE`, `FOLIO_USER_ID`, `FOLIO_EMBEDDING_MODEL`, `FOLIO_WHISPER_MODEL`, `FOLIO_RAG_MIN_SIMILARITY`, `FOLIO_TRUST_PROXY_HOPS`, `FOLIO_RATE_LIMIT_STORE`, `FOLIO_AGENT_WRITE_APPROVAL`.

### Rate limiting and reverse proxies

Rate limits key on the client IP derived from the right side of `X-Forwarded-For` (the side your proxies control), walking left by `FOLIO_TRUST_PROXY_HOPS` entries (default `1`). Deployments behind a CDN or multiple proxies should set the hop count to match and ensure the outermost proxy overwrites or appends `X-Forwarded-For` and blocks direct access to the app port; setting `FOLIO_TRUST_PROXY_HOPS=0` ignores forwarding headers entirely. When `DATABASE_URL` is set, limits are stored in PostgreSQL (`rate_limit_buckets`) so multiple app instances share the same counters; set `FOLIO_RATE_LIMIT_STORE=memory` to keep them per-process. If the shared store is temporarily unreachable, requests fall back to the in-process limiter instead of failing.

### Optional: Local Ollama

```bash
docker compose --profile local-ai up -d
```

Then in the Admin Console choose the Ollama preset (`http://localhost:11434/v1/chat/completions`, model `llama3.2`).

### Gemini Live transcription (required for live transcription and voice input)

Open **Admin Console → Transcription** and paste a Gemini API key from Google AI Studio (and optionally one or more backup keys on separate lines). Keys are encrypted at rest (AES-256-GCM) and never sent to browsers — the server mints short-lived ephemeral tokens per session and fails over across keys when one is rate-limited or rejected. **Gemini Live** (`gemini-transcribe-live-1`) is the only transcription engine and powers live note recording and chat voice input; it detects the spoken language automatically (Tagalog/Taglish/English, etc.). Set an optional custom vocabulary (product names, jargon) to improve recognition. The transcription model is configured only in the Admin Console and is not shown in the workspace UI. Without a key, live transcription and chat voice input are disabled.

### Email (Google SMTP)

Folio sends email directly through **Google SMTP** (`smtp.gmail.com`) — no third-party email service. It powers password reset links, welcome emails on registration, and **Email Share Link** for shared notes. All emails use Folio's design (paper/ink/accent palette, Inter, rounded card, logo header) with plain-text fallbacks.

1. Enable **2-Step Verification** on the Google account, then open **Google Account → Security → App Passwords** and create an app password for "Folio" (16 characters).
2. In `.env.local` set:

   ```bash
   SMTP_HOST="smtp.gmail.com"
   SMTP_PORT="465"
   SMTP_SECURE="true"
   SMTP_USER="yourname@gmail.com"
   SMTP_PASS="abcd efgh ijkl mnop"   # the Google App Password (spaces are ignored)
   SMTP_FROM=""                      # optional; defaults to "Folio" <SMTP_USER>
   FOLIO_APP_URL=""                  # optional public URL for links, e.g. https://notes.example.com
   EMAIL_LOGO_URL=""                 # optional hosted light logo URL (e.g. Cloudinary); avoids sending the logo as an attachment
   EMAIL_LOGO_DARK_URL=""            # optional hosted dark-mode logo URL (shown via prefers-color-scheme: dark)
   ```

3. Restart the dev server, open **Admin Console → Email** to check the connection status, and click **Send test email**.
4. If delivery fails, the admin status and test form show a specific reason (wrong App Password, blocked port, missing variables). Gmail accounts have daily sending limits; use `FOLIO_APP_URL` so reset and share links point at your public URL.

Password reset links are single-use, expire after 30 minutes, are stored only as SHA-256 hashes, and sign out all existing sessions when the password changes. Forgot-password requests never reveal whether an email is registered and are rate-limited per IP and per address.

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

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, security and privacy guidelines, database migration rules, and the pull request checklist.

## License

Copyright 2026 Rafael Udtohan. Licensed under the **Apache License, Version 2.0** — see [LICENSE](LICENSE) and [NOTICE](NOTICE) for details.
