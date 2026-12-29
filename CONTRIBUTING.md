# Contributing to Folio — AI Note Taker Workspace

Thank you for your interest in contributing to **Folio**! This guide covers local setup, architecture conventions, security invariants, and the pull request workflow so your changes land smoothly.

## Table of Contents

- [Code of Conduct](#code-of-conduct)
- [Local Development Setup](#local-development-setup)
- [Project Structure](#project-structure)
- [Security & Privacy Invariants](#security--privacy-invariants)
- [Database Migrations](#database-migrations)
- [UI & Design Conventions](#ui--design-conventions)
- [Testing & Verification](#testing--verification)
- [Pull Request Process](#pull-request-process)
- [Reporting Security Issues](#reporting-security-issues)
- [License](#license)

---

## Code of Conduct

Be respectful, constructive, and collaborative in issues, discussions, and code reviews. Focus feedback on the technical merits and user impact of changes.

---

## Local Development Setup

### Prerequisites

- **Node.js 24.x** (matching CI and production)
- **PostgreSQL 16+** with the `pgvector` and `pgcrypto` extensions (included in `docker-compose.yml`)
- **Docker** (optional, for running local Postgres or Ollama)

### Quick Start

```bash
git clone https://github.com/rafael-fu2025/folio-ai-notes.git
cd folio-ai-notes
cp .env.example .env.local
npm ci
docker compose up -d db
npm run dev
```

Open `http://localhost:3000`.

- For single-user local development without signing in, set `FOLIO_LOCAL_MODE=true` in `.env.local` (loopback only).
- **Never commit `.env.local`** or any real API keys, database credentials, or SMTP passwords.

---

## Project Structure

| Path | Responsibility |
|---|---|
| `src/app/` | Next.js App Router pages and API route handlers (`/api/**`) |
| `src/components/workspace/` | Main three-pane editor, modals, settings, study mode, calendar |
| `src/components/admin/` | Admin Console (`/admin`), AI configuration, model monitoring, user management |
| `src/components/ui/` | Reusable primitives (`CustomSelect`, `Modal`, `ConfirmDialog`, `DropdownMenu`, `Tooltip`) |
| `src/lib/ai/` | AI provider runtime, agent loop, RAG retrieval, streaming, non-blocking telemetry |
| `src/lib/email/` | SMTP transport and inline-styled HTML email templates |
| `src/lib/migrations.ts` | Versioned runtime database migrations (mirrored in `db/schema.sql`) |
| `src/lib/mcpServer.ts` & `mcpTokens.ts` | Per-user isolated Streamable HTTP MCP server & PAT auth |
| `src/store/` | Zustand workspace store |
| `tests/unit/` & `tests/integration/` | Vitest unit, security regression, and DB migration tests |

---

## Security & Privacy Invariants

Folio is built as a multi-user application with strict security boundaries. Every contribution **must** preserve these guarantees:

1. **Tenant Isolation:** Every query against user-owned tables (`notes`, `notebooks`, `tasks`, `calendar_events`, `attachments`, `ai_chat_threads`, `user_api_tokens`, etc.) must filter by the server-verified `user_id` (`requireUser()` / `authenticateMcpRequest()`). Never trust client-supplied user IDs.
2. **Per-Note Privacy Locks (`is_private`):** Notes marked Private must be excluded from all AI prompts, RAG retrieval, summaries, and MCP tools (`is_private = false`). Never leak existence of foreign or private notes.
3. **CSRF & Input Validation:** All cookie-authenticated state-changing endpoints (`POST`, `PUT`, `PATCH`, `DELETE`) must call `assertSameOrigin(req)` and validate request bodies with Zod (`readJson(...)`).
4. **SSRF Protection:** Any server-side outbound HTTP call to user- or admin-supplied URLs must go through `safeFetch*` in `src/lib/safeFetch.ts`.
5. **Secrets & Telemetry Hygiene:**
   - Encrypt stored provider keys with `encryptSecret` / `decryptSecret` (`src/lib/crypto.ts`) and never expose raw keys or admin endpoint URLs to regular workspace users.
   - AI request telemetry (`ai_request_logs`) must log **metadata only** — never store prompt text, note contents, or model outputs.
6. **Strict CSP Nonces:** Avoid introducing inline `<script>` tags or `eval`/`new Function`. Pages inherit per-request nonce CSP from `src/middleware.ts`.

---

## Database Migrations

- Add schema changes as a **new numbered migration** appended to `MIGRATIONS` in `src/lib/migrations.ts` (never edit an already-shipped migration).
- Keep `db/schema.sql` updated to match the final schema shape for fresh installs.
- Use idempotent DDL (`IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`).
- When adding a new table for Supabase deployments, document the required RLS enablement and `folio_app` role grants in your PR description.

---

## UI & Design Conventions

- Reuse components from `src/components/ui/` — in particular, prefer **`CustomSelect`** over native `<select>`, and **`Modal` / `ConfirmDialog`** over browser `alert()`/`confirm()`.
- Follow the app's editorial palette tokens (`paper-*`, `ink-*`, `accent-*`) and verify both **light** and **dark** modes.
- Keep interactive controls keyboard-accessible with clear `aria-label` attributes.

---

## Testing & Verification

Before opening a pull request, run the exact same checks enforced by GitHub Actions (`.github/workflows/ci.yml`):

```bash
npm audit --omit=dev --audit-level=high
npm run typecheck
npm test
npm run lint
npm run build
```

- Add or update unit tests in `tests/unit/` for any new logic, security boundary, or bug fix.
- If you change `package.json` dependencies, regenerate `package-lock.json` cleanly so `npm ci` works across Linux, macOS, and Windows.

---

## Pull Request Process

1. Fork the repository and create a descriptive branch from `main` (e.g. `feat/export-format`, `fix/calendar-timezone`).
2. Keep commits focused with clear messages (Conventional Commits style preferred, e.g. `feat:`, `fix:`, `security:`, `docs:`).
3. Open a pull request describing:
   - What changed and why
   - How you tested it (including screenshots for UI changes)
   - Any new environment variables or database migrations
4. Ensure the **Security & Quality CI** workflow passes cleanly.

---

## Reporting Security Issues

**Please do not report security vulnerabilities in public GitHub issues.**

Instead, report them privately via GitHub Security Advisories on the repository (**Security → Advisories → Report a vulnerability**) or contact the maintainer directly. Include reproduction steps and potential impact so the issue can be investigated and patched promptly.

---

## License

By contributing to Folio, you agree that your contributions will be licensed under the **Apache License, Version 2.0** — see [LICENSE](LICENSE) and [NOTICE](NOTICE) for details.
