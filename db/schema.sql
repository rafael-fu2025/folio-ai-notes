-- Folio PostgreSQL 16 + pgvector Schema
--
-- Reference schema matching the result of the versioned runtime migrations in
-- src/lib/migrations.ts (versions 1-7). At runtime the application applies
-- those migrations automatically in order and tracks them in
-- `schema_migrations`; this file is provided so a fresh PostgreSQL instance
-- (e.g. via docker-compose) can be initialized directly with the same final
-- shape. All statements are idempotent.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "vector";

-- Migration bookkeeping. Left empty here so the runtime migration runner
-- applies (idempotent) migrations and records versions 1-7 on first start.
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INT PRIMARY KEY,
  name       TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Users & sessions
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'member',
  tier          TEXT NOT NULL DEFAULT 'personal',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Account lifecycle and per-service access revocation (migration 23)
  disabled_at       TIMESTAMPTZ,
  disabled_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  disabled_reason   TEXT NOT NULL DEFAULT '',
  disabled_services TEXT[] NOT NULL DEFAULT '{}',
  last_login_at     TIMESTAMPTZ,
  -- TOTP two-factor authentication (migration 24)
  mfa_enabled            BOOLEAN NOT NULL DEFAULT false,
  mfa_secret_enc         TEXT,
  mfa_pending_secret_enc TEXT,
  mfa_recovery_hashes    TEXT[] NOT NULL DEFAULT '{}',
  mfa_last_totp_step     BIGINT
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_token ON user_sessions (token_hash);

-- Per-user revocable MCP Personal Access Tokens (migration 25)
CREATE TABLE IF NOT EXISTS user_api_tokens (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  scope        TEXT NOT NULL DEFAULT 'read' CHECK (scope IN ('read', 'read_write')),
  last_used_at TIMESTAMPTZ,
  expires_at   TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_api_tokens_user ON user_api_tokens (user_id, created_at DESC);

-- OAuth provider links for Google & GitHub sign-in (migration 27)
CREATE TABLE IF NOT EXISTS user_oauth_accounts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider         TEXT NOT NULL CHECK (provider IN ('google', 'github')),
  provider_user_id TEXT NOT NULL,
  email            TEXT NOT NULL DEFAULT '',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_user_id)
);

CREATE INDEX IF NOT EXISTS idx_user_oauth_accounts_user ON user_oauth_accounts (user_id);

-- AI request health & usage telemetry (metadata only, migration 26)
CREATE TABLE IF NOT EXISTS ai_request_logs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID REFERENCES users(id) ON DELETE SET NULL,
  feature         TEXT NOT NULL DEFAULT 'ai',
  model_id        TEXT NOT NULL,
  provider        TEXT NOT NULL DEFAULT '',
  outcome         TEXT NOT NULL CHECK (outcome IN ('ok', 'empty', 'error', 'timeout')),
  http_status     INT,
  latency_ms      INT NOT NULL DEFAULT 0,
  first_token_ms  INT,
  error_summary   TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_request_logs_created ON ai_request_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_request_logs_model_created ON ai_request_logs (model_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_request_logs_user_created ON ai_request_logs (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Notebooks & notes
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS notebooks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  name        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, name),
  CONSTRAINT fk_notebooks_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS notes (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL,
  notebook_id      UUID REFERENCES notebooks(id) ON DELETE SET NULL,
  title            TEXT NOT NULL DEFAULT '',
  note_type        TEXT NOT NULL DEFAULT 'Note'
                   CHECK (note_type IN ('Note', 'Meeting', 'Spec', 'Research', 'Daily', 'Web Clip', 'Person', 'Book', 'Project')),
  content_md       TEXT NOT NULL DEFAULT '',
  content_json     JSONB,
  properties       JSONB NOT NULL DEFAULT '{}'::jsonb,
  tags             TEXT[] NOT NULL DEFAULT '{}',
  is_pinned        BOOLEAN NOT NULL DEFAULT false,
  is_archived      BOOLEAN NOT NULL DEFAULT false,
  is_private       BOOLEAN NOT NULL DEFAULT false,
  share_token      TEXT,
  share_expires_at TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_notes_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_notes_user_updated ON notes (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_notes_user_notebook ON notes (user_id, notebook_id);
CREATE INDEX IF NOT EXISTS idx_notes_tags ON notes USING GIN (tags);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_share_token ON notes (share_token) WHERE share_token IS NOT NULL;

CREATE TABLE IF NOT EXISTS note_links (
  source_note_id  UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  target_note_id  UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (source_note_id, target_note_id),
  CONSTRAINT fk_note_links_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_note_links_target ON note_links (target_note_id);

-- RAG chunks. `embedding` is intentionally an untyped vector so different
-- embedding models/dimensions can coexist; no fixed-dimension HNSW index.
CREATE TABLE IF NOT EXISTS note_chunks (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL,
  note_id         UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  chunk_index     INT NOT NULL,
  content         TEXT NOT NULL,
  content_hash    TEXT,
  embedding       VECTOR,
  embedding_model TEXT,
  embedding_dim   INT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_note_chunks_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_note_chunks_user_note ON note_chunks (user_id, note_id);
CREATE INDEX IF NOT EXISTS idx_note_chunks_fts ON note_chunks USING GIN (to_tsvector('english', content));
CREATE UNIQUE INDEX IF NOT EXISTS idx_note_chunks_note_chunk ON note_chunks (note_id, chunk_index);

-- ---------------------------------------------------------------------------
-- Tasks, transcripts, audio, attachments, calendar, snapshots
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS tasks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  note_id     UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  line_index  INT NOT NULL,
  body        TEXT NOT NULL,
  owner       TEXT,
  due_date    DATE,
  is_done     BOOLEAN NOT NULL DEFAULT false,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_tasks_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_tasks_user_open ON tasks (user_id, is_done, due_date);

CREATE TABLE IF NOT EXISTS transcript_segments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  note_id     UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  speaker     TEXT NOT NULL,
  start_ms    INT NOT NULL,
  end_ms      INT,
  text        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_transcript_segments_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_transcript_note_time ON transcript_segments (note_id, start_ms);

CREATE TABLE IF NOT EXISTS audio_recordings (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  note_id     UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  mime_type   TEXT NOT NULL DEFAULT 'audio/webm',
  data        BYTEA NOT NULL,
  duration_ms INT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_audio_recordings_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_audio_recordings_note ON audio_recordings (note_id, created_at DESC);

-- Attachments cascade when their note is deleted (changed from SET NULL).
CREATE TABLE IF NOT EXISTS attachments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  note_id     UUID REFERENCES notes(id) ON DELETE CASCADE,
  filename    TEXT NOT NULL,
  mime_type   TEXT NOT NULL,
  size_bytes  INT NOT NULL,
  data        BYTEA NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_attachments_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT attachments_note_id_fkey FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_attachments_user ON attachments (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS calendar_events (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL,
  title          TEXT NOT NULL,
  start_time     TIMESTAMPTZ NOT NULL,
  end_time       TIMESTAMPTZ,
  location       TEXT,
  description    TEXT,
  linked_note_id UUID REFERENCES notes(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_calendar_events_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_calendar_events_user_start ON calendar_events (user_id, start_time);

CREATE TABLE IF NOT EXISTS note_snapshots (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  note_id     UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  reason      TEXT NOT NULL,
  title       TEXT NOT NULL,
  content_md  TEXT NOT NULL,
  metadata    JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_note_snapshots_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- AI settings, recipes, proposals, chat, flashcards
-- ---------------------------------------------------------------------------

-- Legacy per-user AI settings table (kept for compatibility; global settings
-- live in system_ai_settings).
CREATE TABLE IF NOT EXISTS ai_settings (
  user_id       UUID PRIMARY KEY,
  provider      TEXT NOT NULL DEFAULT 'local',
  base_url      TEXT NOT NULL DEFAULT '',
  model         TEXT NOT NULL DEFAULT 'llama3.2',
  api_key_enc   TEXT,
  temperature   REAL NOT NULL DEFAULT 0.3,
  tone          TEXT NOT NULL DEFAULT 'concise',
  system_prompt TEXT NOT NULL DEFAULT '',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_ai_settings_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ai_recipes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  name        TEXT NOT NULL,
  prompt      TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_ai_recipes_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS action_proposals (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  note_id     UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  target_app  TEXT NOT NULL,
  title       TEXT NOT NULL,
  payload     JSONB NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'dismissed')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_action_proposals_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS system_ai_settings (
  id                INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  provider          TEXT NOT NULL DEFAULT 'local',
  base_url          TEXT NOT NULL DEFAULT '',
  model             TEXT NOT NULL DEFAULT 'llama3.2',
  model_display_name TEXT NOT NULL DEFAULT '',
  model_logo        TEXT NOT NULL DEFAULT '',
  models            JSONB NOT NULL DEFAULT '[]'::jsonb,
  logo_library      JSONB NOT NULL DEFAULT '[]'::jsonb,
  api_key_enc       TEXT,
  api_keys_enc      TEXT,
  api_key_strategy  TEXT NOT NULL DEFAULT 'failover',
  temperature       REAL NOT NULL DEFAULT 0.3,
  tone              TEXT NOT NULL DEFAULT 'concise',
  system_prompt     TEXT NOT NULL DEFAULT '',
  active_profile_id UUID,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS system_transcription_settings (
  id                     INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  gemini_api_key_enc     TEXT,
  gemini_api_keys_enc    TEXT,
  gemini_key_strategy    TEXT NOT NULL DEFAULT 'failover',
  gemini_model           TEXT NOT NULL DEFAULT 'gemini-transcribe-live-1',
  gemini_tts_model       TEXT NOT NULL DEFAULT 'gemini-2.5-flash-preview-tts',
  gemini_voice           TEXT NOT NULL DEFAULT 'Kore',
  fish_api_key_enc        TEXT,
  fish_api_keys_enc       TEXT,
  fish_key_strategy       TEXT NOT NULL DEFAULT 'failover',
  fish_model              TEXT NOT NULL DEFAULT 's1',
  fish_reference_id       TEXT NOT NULL DEFAULT '',
  elevenlabs_api_key_enc  TEXT,
  elevenlabs_api_keys_enc TEXT,
  elevenlabs_key_strategy TEXT NOT NULL DEFAULT 'failover',
  elevenlabs_voice_id     TEXT NOT NULL DEFAULT '21m00Tcm4TlvDq8ikWAM',
  elevenlabs_model_id     TEXT NOT NULL DEFAULT 'eleven_multilingual_v2',
  tts_provider_order      JSONB NOT NULL DEFAULT '["gemini","fish","elevenlabs"]'::jsonb,
  vocabulary              TEXT NOT NULL DEFAULT '',
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Web search (Serper) settings for the assistant's web tools. (migration 15, 16)
CREATE TABLE IF NOT EXISTS system_web_search_settings (
  id                  INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  serper_api_key_enc  TEXT,
  serper_api_keys_enc TEXT,
  key_strategy        TEXT NOT NULL DEFAULT 'failover',
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO system_web_search_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS system_ai_profiles (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL,
  provider      TEXT NOT NULL DEFAULT 'local',
  base_url      TEXT NOT NULL DEFAULT '',
  model         TEXT NOT NULL DEFAULT '',
  model_display_name TEXT NOT NULL DEFAULT '',
  model_logo    TEXT NOT NULL DEFAULT '',
  models        JSONB NOT NULL DEFAULT '[]'::jsonb,
  api_key_enc   TEXT,
  api_keys_enc  TEXT,
  api_key_strategy TEXT NOT NULL DEFAULT 'failover',
  temperature   DOUBLE PRECISION NOT NULL DEFAULT 0.3,
  tone          TEXT NOT NULL DEFAULT 'concise',
  system_prompt TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- AI chat threads: one conversation per scope. 'workspace' is the "All notebooks"
-- chat, 'unfiled' the default notebook's chat, 'notebook' a notebook's chat. A
-- notebook thread whose notebook was deleted (notebook_id NULL) is kept as a
-- previous chat. (migration 14)
CREATE TABLE IF NOT EXISTS ai_chat_threads (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('workspace', 'unfiled', 'notebook')),
  notebook_id UUID REFERENCES notebooks(id) ON DELETE SET NULL,
  title       TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_ai_chat_threads_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_chat_threads_fixed
  ON ai_chat_threads (user_id, kind)
  WHERE kind IN ('workspace', 'unfiled');

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_chat_threads_notebook
  ON ai_chat_threads (user_id, notebook_id)
  WHERE notebook_id IS NOT NULL;

-- Compaction state ("session memory") per chat thread. (migration 14)
CREATE TABLE IF NOT EXISTS ai_chat_sessions (
  user_id         UUID NOT NULL,
  thread_id       UUID REFERENCES ai_chat_threads(id) ON DELETE CASCADE,
  summary         TEXT NOT NULL DEFAULT '',
  compacted_count INT NOT NULL DEFAULT 0,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_ai_chat_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_chat_sessions_thread ON ai_chat_sessions (thread_id);
CREATE INDEX IF NOT EXISTS idx_ai_chat_sessions_user ON ai_chat_sessions (user_id);

CREATE TABLE IF NOT EXISTS ai_chat_messages (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  thread_id   UUID REFERENCES ai_chat_threads(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content     TEXT NOT NULL,
  citations   JSONB NOT NULL DEFAULT '[]'::jsonb,
  insertable  TEXT,
  is_error    BOOLEAN NOT NULL DEFAULT false,
  tool_calls  JSONB NOT NULL DEFAULT '[]'::jsonb,
  thinking    TEXT NOT NULL DEFAULT '',
  attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_ai_chat_messages_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_messages_user_created ON ai_chat_messages (user_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_ai_chat_messages_thread ON ai_chat_messages (thread_id, created_at ASC);

-- Chat composer attachments (files uploaded in the assistant chat).
CREATE TABLE IF NOT EXISTS chat_attachments (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL,
  filename       TEXT NOT NULL,
  mime_type      TEXT NOT NULL,
  size_bytes     INT NOT NULL,
  kind           TEXT NOT NULL DEFAULT 'binary',
  extracted_text TEXT NOT NULL DEFAULT '',
  note           TEXT NOT NULL DEFAULT '',
  data           BYTEA NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_chat_attachments_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chat_attachments_user_created ON chat_attachments (user_id, created_at DESC);

-- Persisted Study Mode audio overviews (script + generated voice audio). (migration 22)
CREATE TABLE IF NOT EXISTS note_audio_overviews (
  note_id      UUID PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  script       TEXT NOT NULL,
  audio        BYTEA,
  mime_type    TEXT NOT NULL DEFAULT 'audio/wav',
  voice        TEXT NOT NULL DEFAULT '',
  tts_source   TEXT NOT NULL DEFAULT 'browser',
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_note_audio_overviews_user
  ON note_audio_overviews (user_id);

CREATE TABLE IF NOT EXISTS flashcards (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL,
  note_id        UUID REFERENCES notes(id) ON DELETE SET NULL,
  front          TEXT NOT NULL,
  back           TEXT NOT NULL,
  ease_factor    REAL NOT NULL DEFAULT 2.5,
  interval_days  INT NOT NULL DEFAULT 1,
  next_review_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_flashcards_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_flashcards_user_review ON flashcards (user_id, next_review_at);

-- ---------------------------------------------------------------------------
-- Collaboration & audit (migration 4)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS whiteboard_boards (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action        TEXT NOT NULL,
  target_type   TEXT,
  target_id     TEXT,
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at DESC);

-- ---------------------------------------------------------------------------
-- Shared rate limiting (migration 11)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  key      TEXT PRIMARY KEY,
  hits     INT NOT NULL DEFAULT 0,
  reset_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_reset_at
  ON rate_limit_buckets (reset_at);

-- ---------------------------------------------------------------------------
-- Agent write-tool approvals (migration 12)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS agent_tool_approvals (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id    UUID REFERENCES ai_chat_messages(id) ON DELETE CASCADE,
  tool_call_id  TEXT NOT NULL,
  tool_name     TEXT NOT NULL,
  arguments     JSONB NOT NULL DEFAULT '{}'::jsonb,
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  result_output TEXT,
  result_error  BOOLEAN NOT NULL DEFAULT false,
  expires_at    TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_agent_tool_approvals_user_status
  ON agent_tool_approvals (user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_tool_approvals_message
  ON agent_tool_approvals (message_id);

-- ---------------------------------------------------------------------------
-- Password reset tokens (migration 17)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user
  ON password_reset_tokens (user_id);
CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_expires
  ON password_reset_tokens (expires_at);


-- ---------------------------------------------------------------------------
-- Note trash (migration 18)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS note_trash (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  original_note_id UUID NOT NULL,
  title            TEXT NOT NULL DEFAULT '',
  note_type        TEXT NOT NULL DEFAULT 'Note',
  notebook_name    TEXT,
  preview          TEXT NOT NULL DEFAULT '',
  word_count       INT NOT NULL DEFAULT 0,
  char_count       INT NOT NULL DEFAULT 0,
  is_empty         BOOLEAN NOT NULL DEFAULT true,
  deleted_via      TEXT NOT NULL DEFAULT 'user',
  payload          JSONB NOT NULL,
  deleted_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at       TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_note_trash_user_deleted
  ON note_trash (user_id, deleted_at DESC);
CREATE INDEX IF NOT EXISTS idx_note_trash_expires
  ON note_trash (expires_at);

CREATE TABLE IF NOT EXISTS note_trash_blobs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trash_id     UUID NOT NULL REFERENCES note_trash(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('attachment', 'audio')),
  original_id  UUID NOT NULL,
  filename     TEXT,
  mime_type    TEXT NOT NULL,
  size_bytes   INT NOT NULL,
  duration_ms  INT,
  data         BYTEA NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_note_trash_blobs_trash
  ON note_trash_blobs (trash_id);

-- ---------------------------------------------------------------------------
-- Agent approval preview (migration 19)
-- ---------------------------------------------------------------------------

ALTER TABLE agent_tool_approvals ADD COLUMN IF NOT EXISTS preview JSONB;

-- ---------------------------------------------------------------------------
-- Site visitor analytics (migration 28)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS site_visits (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_hash  TEXT NOT NULL,
  ip_address    TEXT NOT NULL DEFAULT '',
  country       TEXT NOT NULL DEFAULT '',
  region        TEXT NOT NULL DEFAULT '',
  city          TEXT NOT NULL DEFAULT '',
  path          TEXT NOT NULL DEFAULT '/',
  referrer_host TEXT NOT NULL DEFAULT '',
  browser       TEXT NOT NULL DEFAULT '',
  os            TEXT NOT NULL DEFAULT '',
  device_type   TEXT NOT NULL DEFAULT 'desktop',
  user_id       UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_site_visits_created_at
  ON site_visits (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_site_visits_visitor_created
  ON site_visits (visitor_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_site_visits_country_created
  ON site_visits (country, created_at DESC);

-- ---------------------------------------------------------------------------
-- User feedback & feature requests (migration 29)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS user_feedback (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         TEXT NOT NULL CHECK (kind IN ('feature', 'feedback', 'bug')),
  title        TEXT NOT NULL,
  message      TEXT NOT NULL,
  sender_name  TEXT NOT NULL DEFAULT '',
  sender_email TEXT NOT NULL DEFAULT '',
  user_id      UUID REFERENCES users(id) ON DELETE SET NULL,
  status       TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'planned', 'in_progress', 'done', 'dismissed')),
  admin_note   TEXT NOT NULL DEFAULT '',
  ip_address   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_feedback_created_at
  ON user_feedback (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_feedback_status_created
  ON user_feedback (status, created_at DESC);

-- ---------------------------------------------------------------------------
-- Outgoing email delivery logs (metadata only, migration 33)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS email_delivery_logs (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category       TEXT NOT NULL DEFAULT 'other',
  status         TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'skipped')),
  recipient      TEXT NOT NULL DEFAULT '',
  subject        TEXT NOT NULL DEFAULT '',
  message_id     TEXT NOT NULL DEFAULT '',
  error_code     TEXT NOT NULL DEFAULT '',
  error_summary  TEXT NOT NULL DEFAULT '',
  latency_ms     INT NOT NULL DEFAULT 0,
  actor_user_id  UUID REFERENCES users(id) ON DELETE SET NULL,
  target_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_delivery_logs_created
  ON email_delivery_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_delivery_logs_status_created
  ON email_delivery_logs (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_delivery_logs_category_created
  ON email_delivery_logs (category, created_at DESC);
