# Deploying Folio to Vercel (Free Tier) + Supabase (Free Tier)

This guide covers deploying Folio with **Vercel** (Next.js App Router frontend + API routes) and **Supabase** (managed PostgreSQL 16 + `pgvector`).

---

## 1. Set up the Supabase Database

1. Create a free Supabase project at [supabase.com](https://supabase.com).
2. In **Database -> Extensions**, ensure **`vector`** (`pgvector`) and **`pgcrypto`** are enabled (Folio's runtime migration also enables them automatically if permitted).
3. In **Connect -> Connection String**, copy two PostgreSQL URIs:
   - **Transaction Pooler (port `6543`)** -> use for `DATABASE_URL` (best for Vercel serverless functions).
   - **Session Pooler (port `5432`)** (or Direct connection if IPv6 is enabled) -> use for `DIRECT_URL` (used for schema migrations).
4. Folio automatically enables TLS for `*.supabase.co` and `*.supabase.com` hosts, caps the per-lambda pool size to `3` on Vercel, and runs all 23 idempotent migrations on first request (or when `/api/health` is called).

> **Tip (Strict TLS pinning):** Optionally download Supabase's root CA certificate from **Settings -> Database -> SSL Configuration**, base64-encode it, and set `DATABASE_SSL_CA` + `DATABASE_SSL_REJECT_UNAUTHORIZED="true"` in Vercel.

---

## 2. Configure Vercel Environment Variables

Generate two strong secrets locally before importing the repository to Vercel:

```bash
openssl rand -hex 32   # -> FOLIO_ENCRYPTION_KEY
openssl rand -hex 32   # -> FOLIO_BOOTSTRAP_TOKEN
```

Add these environment variables in **Vercel -> Project Settings -> Environment Variables** (Production & Preview):

| Variable | Required | Value / Notes |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Supabase **Transaction Pooler** URI (port `6543`) |
| `DIRECT_URL` | Recommended | Supabase **Session Pooler** URI (port `5432`) for migrations |
| `DATABASE_SSL` | Recommended | `true` (auto-enabled for Supabase hosts) |
| `FOLIO_ENCRYPTION_KEY` | **Yes** | 64-char hex secret (`openssl rand -hex 32`) — encrypts AI/Gemini/Serper keys at rest |
| `FOLIO_APP_URL` | **Yes** | Your canonical URL, e.g. `https://your-app.vercel.app` (prevents reset-link poisoning) |
| `FOLIO_LOCAL_MODE` | **Yes** | `false` (always disabled on Vercel as defense-in-depth) |
| `FOLIO_ALLOW_REGISTRATION` | Initial setup | Set `true` briefly to create your first owner account, then set back to `false` |
| `FOLIO_BOOTSTRAP_TOKEN` | Initial setup | 32+ char random secret required to claim the initial **owner** role on registration |
| `FOLIO_AGENT_WRITE_APPROVAL` | Optional | `all` (default — requires approval for all agent writes & untrusted URL fetches) |
| `FOLIO_RATE_LIMIT_STORE` | Optional | `postgres` (default — shares rate limits across Vercel serverless instances) |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS` | Optional | Required only for password-reset, welcome, and share emails |

> **Client IP & Rate Limiting on Vercel:** Folio automatically trusts Vercel's platform-injected `x-vercel-forwarded-for` header (`VERCEL=1`) and also enforces per-user rate limits on authenticated AI, TTS, transcription, and import endpoints.

---

## 3. Deploy & Bootstrap the Owner Account

1. Push this repository to GitHub and import it in Vercel (Framework Preset: **Next.js**).
2. `vercel.json` is already configured with `maxDuration: 60` on AI, import/export, transcription, and SSE routes (compatible with Vercel Hobby Free Tier).
3. After deployment finishes, verify the database and migrations by opening:
   ```
   https://your-app.vercel.app/api/health
   ```
   Expected response: `{"ok":true,"status":"healthy","database":"ok"}`.
4. With `FOLIO_ALLOW_REGISTRATION="true"` and `FOLIO_BOOTSTRAP_TOKEN` set, register your first account (supplying the bootstrap token, min 10-char password) to become the workspace **owner**.
5. Once signed in, set `FOLIO_ALLOW_REGISTRATION="false"` (unless you want public signups) and configure your AI provider, Gemini transcription, and Serper web search keys inside **`/admin`**.

---

## 4. Free-Tier Platform Limits to Keep in Mind

- **Vercel request body limit (4.5 MB):** Vercel Serverless Functions reject HTTP request bodies larger than **4.5 MB**. Large audio/attachment uploads (> 4.5 MB) will return HTTP 413 on Vercel Hobby/Pro unless uploaded directly to object storage (e.g., Supabase Storage).
- **Realtime SSE on Vercel:** `/api/workspace/events` gracefully cycles connections every 25 seconds on Vercel (`retry: 3000`) so clients stay connected without hitting serverless timeouts, and Postgres `LISTEN` is disabled on serverless lambdas to preserve Supabase pooler connections.
- **Supabase Free Tier storage (500 MB):** Attachments and audio recordings are stored in PostgreSQL `bytea` columns; keep an eye on database size in Supabase's dashboard if uploading many large files.
