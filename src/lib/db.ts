import { Pool, PoolClient } from 'pg';

const globalForPg = globalThis as unknown as {
  folioPgPool?: Pool;
  folioSchemaReady?: Promise<void>;
};

export const DEFAULT_USER_ID =
  process.env.FOLIO_USER_ID || '00000000-0000-0000-0000-000000000001';

export function getPool(): Pool {
  if (!globalForPg.folioPgPool) {
    const connectionString =
      process.env.DATABASE_URL ||
      'postgresql://folio:folio_dev_password@localhost:5432/folio';
    globalForPg.folioPgPool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
  }
  return globalForPg.folioPgPool;
}

export async function ensureDatabaseReady(): Promise<void> {
  if (!globalForPg.folioSchemaReady) {
    globalForPg.folioSchemaReady = (async () => {
      const pool = getPool();
      const client = await pool.connect();
      try {
        await client.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto";`);
        await client.query(`CREATE EXTENSION IF NOT EXISTS "vector";`);
        await client.query(`
          CREATE TABLE IF NOT EXISTS users (
            id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            email         TEXT NOT NULL UNIQUE,
            name          TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            role          TEXT NOT NULL DEFAULT 'member',
            created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
          );
          ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'member';
          ALTER TABLE users ADD COLUMN IF NOT EXISTS tier TEXT NOT NULL DEFAULT 'personal';
          CREATE TABLE IF NOT EXISTS user_sessions (
            id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            token_hash  TEXT NOT NULL UNIQUE,
            expires_at  TIMESTAMPTZ NOT NULL,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
          );
          CREATE INDEX IF NOT EXISTS idx_user_sessions_token ON user_sessions (token_hash);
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
                          CHECK (note_type IN ('Note', 'Meeting', 'Spec', 'Research', 'Daily', 'Web Clip', 'Person', 'Book', 'Project')),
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
          CREATE INDEX IF NOT EXISTS idx_note_chunks_user_note ON note_chunks (user_id, note_id);
          CREATE INDEX IF NOT EXISTS idx_note_chunks_fts ON note_chunks USING GIN (to_tsvector('english', content));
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
          CREATE TABLE IF NOT EXISTS audio_recordings (
            id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id     UUID NOT NULL,
            note_id     UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
            mime_type   TEXT NOT NULL DEFAULT 'audio/webm',
            data        BYTEA NOT NULL,
            duration_ms INT,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
          );
          CREATE INDEX IF NOT EXISTS idx_audio_recordings_note ON audio_recordings (note_id, created_at DESC);
          CREATE TABLE IF NOT EXISTS attachments (
            id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id     UUID NOT NULL,
            note_id     UUID REFERENCES notes(id) ON DELETE SET NULL,
            filename    TEXT NOT NULL,
            mime_type   TEXT NOT NULL,
            size_bytes  INT NOT NULL,
            data        BYTEA NOT NULL,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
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
            created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
          );
          CREATE INDEX IF NOT EXISTS idx_calendar_events_user_start ON calendar_events (user_id, start_time);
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
            base_url      TEXT NOT NULL DEFAULT '',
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
          CREATE TABLE IF NOT EXISTS system_ai_settings (
            id            INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
            provider      TEXT NOT NULL DEFAULT 'local',
            base_url      TEXT NOT NULL DEFAULT '',
            model         TEXT NOT NULL DEFAULT 'llama3.2',
            api_key_enc   TEXT,
            temperature   REAL NOT NULL DEFAULT 0.3,
            tone          TEXT NOT NULL DEFAULT 'concise',
            system_prompt TEXT NOT NULL DEFAULT '',
            updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
          );
          INSERT INTO system_ai_settings (id, provider, base_url, model, api_key_enc, temperature, tone, system_prompt, updated_at)
          SELECT 1, provider, base_url, model, api_key_enc, temperature, tone, system_prompt, updated_at
          FROM ai_settings
          ORDER BY updated_at DESC
          LIMIT 1
          ON CONFLICT (id) DO NOTHING;
          ALTER TABLE notes ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT false;
          ALTER TABLE notes ADD COLUMN IF NOT EXISTS share_token TEXT;
          CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_share_token ON notes (share_token) WHERE share_token IS NOT NULL;
          ALTER TABLE notes DROP CONSTRAINT IF EXISTS notes_note_type_check;
          ALTER TABLE notes ADD CONSTRAINT notes_note_type_check CHECK (note_type IN ('Note', 'Meeting', 'Spec', 'Research', 'Daily', 'Web Clip', 'Person', 'Book', 'Project'));
          CREATE TABLE IF NOT EXISTS flashcards (
            id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id        UUID NOT NULL,
            note_id        UUID REFERENCES notes(id) ON DELETE SET NULL,
            front          TEXT NOT NULL,
            back           TEXT NOT NULL,
            ease_factor    REAL NOT NULL DEFAULT 2.5,
            interval_days  INT NOT NULL DEFAULT 1,
            next_review_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
          );
          CREATE INDEX IF NOT EXISTS idx_flashcards_user_review ON flashcards (user_id, next_review_at);
          ALTER TABLE system_ai_settings ADD COLUMN IF NOT EXISTS api_keys_enc TEXT;
ALTER TABLE system_ai_settings ADD COLUMN IF NOT EXISTS active_profile_id UUID;

CREATE TABLE IF NOT EXISTS system_ai_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'local',
  base_url TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  api_key_enc TEXT,
  api_keys_enc TEXT,
  temperature DOUBLE PRECISION NOT NULL DEFAULT 0.3,
  tone TEXT NOT NULL DEFAULT 'concise',
  system_prompt TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
          CREATE TABLE IF NOT EXISTS ai_chat_sessions (
            user_id         UUID PRIMARY KEY,
            summary         TEXT NOT NULL DEFAULT '',
            compacted_count INT NOT NULL DEFAULT 0,
            updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
          );
          CREATE TABLE IF NOT EXISTS ai_chat_messages (
            id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id    UUID NOT NULL,
            role       TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
            content    TEXT NOT NULL,
            citations  JSONB NOT NULL DEFAULT '[]'::jsonb,
            insertable TEXT,
            is_error   BOOLEAN NOT NULL DEFAULT false,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
          );
          CREATE INDEX IF NOT EXISTS idx_ai_chat_messages_user_created ON ai_chat_messages (user_id, created_at ASC);
          UPDATE users
          SET role = 'owner'
          WHERE id = (
            SELECT id FROM users ORDER BY created_at ASC LIMIT 1
          )
          AND NOT EXISTS (
            SELECT 1 FROM users WHERE role IN ('owner', 'admin')
          );
        `);
      } finally {
        client.release();
      }
    })().catch((err) => {
      globalForPg.folioSchemaReady = undefined;
      throw err;
    });
  }
  return globalForPg.folioSchemaReady;
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  await ensureDatabaseReady();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export function formatMsToTimestamp(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function parseTimestampToMs(ts: string): number {
  const parts = ts.trim().split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  return parts[0] * 1000;
}
