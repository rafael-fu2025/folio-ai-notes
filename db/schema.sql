-- Folio PostgreSQL 16 + pgvector Schema
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "vector";

CREATE TABLE IF NOT EXISTS notebooks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  name        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);

CREATE TABLE IF NOT EXISTS notes (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL,
  notebook_id   UUID REFERENCES notebooks(id) ON DELETE SET NULL,
  title         TEXT NOT NULL DEFAULT '',
  note_type     TEXT NOT NULL DEFAULT 'Note'
                CHECK (note_type IN ('Note', 'Meeting', 'Spec', 'Research', 'Daily', 'Web Clip')),
  content_md    TEXT NOT NULL DEFAULT '',
  content_json  JSONB,
  properties    JSONB NOT NULL DEFAULT '{}'::jsonb,
  tags          TEXT[] NOT NULL DEFAULT '{}',
  is_pinned     BOOLEAN NOT NULL DEFAULT false,
  is_archived   BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notes_user_updated ON notes (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_notes_tags ON notes USING GIN (tags);

CREATE TABLE IF NOT EXISTS note_links (
  source_note_id  UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  target_note_id  UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (source_note_id, target_note_id)
);

CREATE INDEX IF NOT EXISTS idx_note_links_target ON note_links (target_note_id);

CREATE TABLE IF NOT EXISTS note_chunks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  note_id     UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  chunk_index INT NOT NULL,
  content     TEXT NOT NULL,
  embedding   VECTOR(1536),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_note_chunks_embedding
  ON note_chunks USING hnsw (embedding vector_cosine_ops);

CREATE TABLE IF NOT EXISTS tasks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  note_id     UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  line_index  INT NOT NULL,
  body        TEXT NOT NULL,
  owner       TEXT,
  due_date    DATE,
  is_done     BOOLEAN NOT NULL DEFAULT false,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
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
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_transcript_note_time ON transcript_segments (note_id, start_ms);

CREATE TABLE IF NOT EXISTS note_snapshots (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  note_id     UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  reason      TEXT NOT NULL,
  title       TEXT NOT NULL,
  content_md  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_settings (
  user_id       UUID PRIMARY KEY,
  provider      TEXT NOT NULL DEFAULT 'local',
  base_url      TEXT NOT NULL DEFAULT 'http://localhost:11434/v1/chat/completions',
  model         TEXT NOT NULL DEFAULT 'llama3.2',
  api_key_enc   TEXT,
  temperature   REAL NOT NULL DEFAULT 0.3,
  tone          TEXT NOT NULL DEFAULT 'concise',
  system_prompt TEXT NOT NULL DEFAULT '',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_recipes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  name        TEXT NOT NULL,
  prompt      TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS action_proposals (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL,
  note_id     UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  target_app  TEXT NOT NULL,
  title       TEXT NOT NULL,
  payload     JSONB NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'dismissed')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
