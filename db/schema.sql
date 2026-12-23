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
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_token ON user_sessions (token_hash);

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
  api_key_enc       TEXT,
  api_keys_enc      TEXT,
  temperature       REAL NOT NULL DEFAULT 0.3,
  tone              TEXT NOT NULL DEFAULT 'concise',
  system_prompt     TEXT NOT NULL DEFAULT '',
  active_profile_id UUID,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS system_transcription_settings (
  id                  INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  gemini_api_key_enc  TEXT,
  gemini_api_keys_enc TEXT,
  gemini_model        TEXT NOT NULL DEFAULT 'gemini-transcribe-live-1',
  vocabulary          TEXT NOT NULL DEFAULT '',
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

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
  temperature   DOUBLE PRECISION NOT NULL DEFAULT 0.3,
  tone          TEXT NOT NULL DEFAULT 'concise',
  system_prompt TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_chat_sessions (
  user_id         UUID PRIMARY KEY,
  summary         TEXT NOT NULL DEFAULT '',
  compacted_count INT NOT NULL DEFAULT 0,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_ai_chat_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ai_chat_messages (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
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
