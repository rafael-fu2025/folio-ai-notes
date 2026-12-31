import type { PoolClient } from 'pg';

export interface Migration {
  version: number;
  name: string;
  up: (client: PoolClient) => Promise<void>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveLocalOwnerId(): string {
  const candidate = (process.env.FOLIO_USER_ID || '').trim();
  if (UUID_RE.test(candidate)) return candidate.toLowerCase();
  return '00000000-0000-0000-0000-000000000001';
}

/**
 * Version 1: baseline schema. Mirrors the historical runtime schema created by
 * db.ts so that both fresh databases and databases bootstrapped by older
 * releases converge to the same state. All statements are idempotent.
 */
const baselineMigration: Migration = {
  version: 1,
  name: 'baseline',
  up: async (client) => {
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pgcrypto') THEN
          CREATE EXTENSION IF NOT EXISTS "pgcrypto";
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
          CREATE EXTENSION IF NOT EXISTS "vector";
        END IF;
      END $$;

      CREATE TABLE IF NOT EXISTS users (
        id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email         TEXT NOT NULL UNIQUE,
        name          TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role          TEXT NOT NULL DEFAULT 'member',
        tier          TEXT NOT NULL DEFAULT 'personal',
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
        is_private    BOOLEAN NOT NULL DEFAULT false,
        share_token   TEXT,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      ALTER TABLE notes ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE notes ADD COLUMN IF NOT EXISTS share_token TEXT;
      CREATE INDEX IF NOT EXISTS idx_notes_user_updated ON notes (user_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_notes_tags ON notes USING GIN (tags);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_share_token ON notes (share_token) WHERE share_token IS NOT NULL;
      ALTER TABLE notes DROP CONSTRAINT IF EXISTS notes_note_type_check;
      ALTER TABLE notes ADD CONSTRAINT notes_note_type_check CHECK (note_type IN ('Note', 'Meeting', 'Spec', 'Research', 'Daily', 'Web Clip', 'Person', 'Book', 'Project'));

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
        id                INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        provider          TEXT NOT NULL DEFAULT 'local',
        base_url          TEXT NOT NULL DEFAULT '',
        model             TEXT NOT NULL DEFAULT 'llama3.2',
        api_key_enc       TEXT,
        api_keys_enc      TEXT,
        temperature       REAL NOT NULL DEFAULT 0.3,
        tone              TEXT NOT NULL DEFAULT 'concise',
        system_prompt     TEXT NOT NULL DEFAULT '',
        active_profile_id UUID,
        updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      ALTER TABLE system_ai_settings ADD COLUMN IF NOT EXISTS api_keys_enc TEXT;
      ALTER TABLE system_ai_settings ADD COLUMN IF NOT EXISTS active_profile_id UUID;

      CREATE TABLE IF NOT EXISTS system_ai_profiles (
        id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name          TEXT NOT NULL,
        provider      TEXT NOT NULL DEFAULT 'local',
        base_url      TEXT NOT NULL DEFAULT '',
        model         TEXT NOT NULL DEFAULT '',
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

      -- One-time legacy backfill: prefer the most recently updated per-user AI
      -- settings row when no global settings row exists yet.
      INSERT INTO system_ai_settings (id, provider, base_url, model, api_key_enc, temperature, tone, system_prompt, updated_at)
      SELECT 1, provider, base_url, model, api_key_enc, temperature, tone, system_prompt, updated_at
      FROM ai_settings
      ORDER BY updated_at DESC
      LIMIT 1
      ON CONFLICT (id) DO NOTHING;

      -- One-time promotion of the earliest user to owner when nobody is an
      -- owner/admin yet. Runs inside this versioned migration only.
      UPDATE users
      SET role = 'owner'
      WHERE id = (
        SELECT id FROM users ORDER BY created_at ASC LIMIT 1
      )
      AND NOT EXISTS (
        SELECT 1 FROM users WHERE role IN ('owner', 'admin')
      );
    `);
  },
};

/**
 * Version 2: RAG chunk hashing + untyped embedding vectors.
 * Removes the fixed-dimension HNSW index (if any existed from the old
 * db/schema.sql), relaxes the embedding column to untyped `vector` so
 * different embedding dimensions can coexist, and enforces one chunk per
 * (note_id, chunk_index).
 */
const ragChunkHashingMigration: Migration = {
  version: 2,
  name: 'rag-chunk-hashing',
  up: async (client) => {
    await client.query(`
      ALTER TABLE note_chunks ADD COLUMN IF NOT EXISTS content_hash TEXT;
      ALTER TABLE note_chunks ADD COLUMN IF NOT EXISTS embedding_model TEXT;
      ALTER TABLE note_chunks ADD COLUMN IF NOT EXISTS embedding_dim INT;

      -- A fixed-dimension HNSW index on vector(1536) cannot be rebuilt onto an
      -- untyped vector column, so drop it before changing the column type.
      DROP INDEX IF EXISTS idx_note_chunks_embedding;

      DO $$
      DECLARE
        current_type text;
      BEGIN
        SELECT format_type(a.atttypid, a.atttypmod)
          INTO current_type
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema()
          AND c.relname = 'note_chunks'
          AND a.attname = 'embedding'
          AND a.attnum > 0
          AND NOT a.attisdropped;

        IF current_type IS NOT NULL AND current_type <> 'vector' THEN
          EXECUTE 'ALTER TABLE note_chunks ALTER COLUMN embedding TYPE vector USING embedding::vector';
        END IF;
      END $$;

      -- Deduplicate any legacy duplicate chunks, keeping the earliest row.
      DELETE FROM note_chunks a
      USING note_chunks b
      WHERE a.note_id = b.note_id
        AND a.chunk_index = b.chunk_index
        AND a.ctid > b.ctid;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_note_chunks_note_chunk
        ON note_chunks (note_id, chunk_index);
    `);
  },
};

/**
 * Version 3: user foreign keys + attachment cascade.
 * Creates the synthetic local owner, backfills disabled placeholder users for
 * orphaned user_id values, then adds ON DELETE CASCADE foreign keys to every
 * user-owned table. Also changes attachments.note_id to ON DELETE CASCADE.
 */
const userFksMigration: Migration = {
  version: 3,
  name: 'user-fks',
  up: async (client) => {
    const ownerId = resolveLocalOwnerId();
    await client.query(
      `INSERT INTO users (id, email, name, password_hash, role, tier)
       VALUES ($1, 'local@folio.workspace', 'Local Owner', '!disabled', 'owner', 'team')
       ON CONFLICT DO NOTHING`,
      [ownerId]
    );

    await client.query(`
      INSERT INTO users (id, email, name, password_hash, role, tier)
      SELECT o.user_id,
             'orphan+' || o.user_id::text || '@invalid.local',
             'Deleted User',
             '!disabled',
             'member',
             'personal'
      FROM (
        SELECT user_id FROM notebooks
        UNION SELECT user_id FROM notes
        UNION SELECT user_id FROM note_links
        UNION SELECT user_id FROM note_chunks
        UNION SELECT user_id FROM tasks
        UNION SELECT user_id FROM transcript_segments
        UNION SELECT user_id FROM audio_recordings
        UNION SELECT user_id FROM attachments
        UNION SELECT user_id FROM calendar_events
        UNION SELECT user_id FROM note_snapshots
        UNION SELECT user_id FROM ai_recipes
        UNION SELECT user_id FROM action_proposals
        UNION SELECT user_id FROM ai_chat_sessions
        UNION SELECT user_id FROM ai_chat_messages
        UNION SELECT user_id FROM flashcards
      ) o
      LEFT JOIN users u ON u.id = o.user_id
      WHERE o.user_id IS NOT NULL AND u.id IS NULL
      ON CONFLICT DO NOTHING;

      DELETE FROM ai_settings
      WHERE user_id NOT IN (SELECT id FROM users);

      DO $$
      DECLARE
        tbl text;
        cname text;
      BEGIN
        FOREACH tbl IN ARRAY ARRAY[
          'notebooks', 'notes', 'note_links', 'note_chunks', 'tasks',
          'transcript_segments', 'audio_recordings', 'attachments',
          'calendar_events', 'note_snapshots', 'ai_recipes', 'action_proposals',
          'ai_chat_sessions', 'ai_chat_messages', 'flashcards', 'ai_settings'
        ] LOOP
          cname := 'fk_' || tbl || '_user';
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = cname AND conrelid = to_regclass(tbl)
          ) THEN
            BEGIN
              EXECUTE format(
                'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE',
                tbl,
                cname
              );
            EXCEPTION WHEN duplicate_object THEN
              NULL;
            END;
          END IF;
        END LOOP;
      END $$;

      -- attachments.note_id previously used ON DELETE SET NULL; make deleting
      -- a note cascade to its attachments. Drop any existing FK from
      -- attachments to notes (whatever its name) and recreate with CASCADE.
      DO $$
      DECLARE
        con record;
      BEGIN
        FOR con IN
          SELECT c.conname
          FROM pg_constraint c
          WHERE c.conrelid = to_regclass('attachments')
            AND c.confrelid = to_regclass('notes')
            AND c.contype = 'f'
        LOOP
          EXECUTE format('ALTER TABLE attachments DROP CONSTRAINT %I', con.conname);
        END LOOP;
      END $$;

      DO $$
      BEGIN
        ALTER TABLE attachments
          ADD CONSTRAINT attachments_note_id_fkey
          FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object THEN
        NULL;
      END $$;
    `);
  },
};

/**
 * Version 4: snapshot metadata, note share expiry, whiteboard boards, audit logs.
 */
const snapshotsBoardsAuditMigration: Migration = {
  version: 4,
  name: 'snapshots-boards-audit-share-expiry',
  up: async (client) => {
    await client.query(`
      ALTER TABLE note_snapshots ADD COLUMN IF NOT EXISTS metadata JSONB;
      ALTER TABLE notes ADD COLUMN IF NOT EXISTS share_expires_at TIMESTAMPTZ;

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
    `);
  },
};

/**
 * Version 5: global transcription settings (Gemini Live transcription API key,
 * model and custom vocabulary), stored separately from chat AI settings.
 */
const transcriptionSettingsMigration: Migration = {
  version: 5,
  name: 'transcription-settings',
  up: async (client) => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS system_transcription_settings (
        id                  INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        gemini_api_key_enc  TEXT,
        gemini_model        TEXT NOT NULL DEFAULT 'gemini-transcribe-live-1',
        vocabulary          TEXT NOT NULL DEFAULT '',
        updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      INSERT INTO system_transcription_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
    `);
  },
};

/**
 * Version 6: agentic chat metadata (persisted tool calls + reasoning trace) and
 * multiple Gemini transcription API keys (primary + encrypted backup list).
 */
const agentAndTranscriptionKeysMigration: Migration = {
  version: 6,
  name: 'agent-tools-transcription-keys',
  up: async (client) => {
    await client.query(`
      ALTER TABLE ai_chat_messages
        ADD COLUMN IF NOT EXISTS tool_calls JSONB NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS thinking TEXT NOT NULL DEFAULT '';
      ALTER TABLE system_transcription_settings
        ADD COLUMN IF NOT EXISTS gemini_api_keys_enc TEXT;
    `);
  },
};

/**
 * Version 7: friendly model display names so admins can label the configured
 * model (e.g. "DeepSeek Flash") without changing the actual model id.
 */
const modelDisplayNameMigration: Migration = {
  version: 7,
  name: 'ai-model-display-name',
  up: async (client) => {
    await client.query(`
      ALTER TABLE system_ai_settings
        ADD COLUMN IF NOT EXISTS model_display_name TEXT NOT NULL DEFAULT '';
      ALTER TABLE system_ai_profiles
        ADD COLUMN IF NOT EXISTS model_display_name TEXT NOT NULL DEFAULT '';
    `);
  },
};

/**
 * Version 8: chat attachments (files uploaded in the AI chat composer) with
 * extracted text for model context and raw bytes for vision/downloads.
 * Also persists the attachment metadata snapshot on chat messages.
 */
const chatAttachmentsMigration: Migration = {
  version: 8,
  name: 'chat-attachments',
  up: async (client) => {
    await client.query(`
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
      CREATE INDEX IF NOT EXISTS idx_chat_attachments_user_created
        ON chat_attachments (user_id, created_at DESC);
      ALTER TABLE ai_chat_messages
        ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb;
    `);
  },
};

/**
 * Version 9: optional admin-uploaded model logo (data URL) shown beside the
 * model name in the chat composer, per global settings and per saved profile.
 */
const aiModelLogoMigration: Migration = {
  version: 9,
  name: 'ai-model-logo',
  up: async (client) => {
    await client.query(`
      ALTER TABLE system_ai_settings
        ADD COLUMN IF NOT EXISTS model_logo TEXT NOT NULL DEFAULT '';
      ALTER TABLE system_ai_profiles
        ADD COLUMN IF NOT EXISTS model_logo TEXT NOT NULL DEFAULT '';
    `);
  },
};

/**
 * Version 10: multiple selectable models per provider (JSONB array of
 * { id, displayName?, logo? }), each with its own optional logo/display name.
 */
const aiModelOptionsMigration: Migration = {
  version: 10,
  name: 'ai-model-options',
  up: async (client) => {
    await client.query(`
      ALTER TABLE system_ai_settings
        ADD COLUMN IF NOT EXISTS models JSONB NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE system_ai_profiles
        ADD COLUMN IF NOT EXISTS models JSONB NOT NULL DEFAULT '[]'::jsonb;
    `);
  },
};

/**
 * Version 11: shared rate-limit buckets so limits are enforced across multiple
 * app instances (atomic fixed-window counter keyed by scope + client IP).
 */
const rateLimitBucketsMigration: Migration = {
  version: 11,
  name: 'rate-limit-buckets',
  up: async (client) => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS rate_limit_buckets (
        key      TEXT PRIMARY KEY,
        hits     INT NOT NULL DEFAULT 0,
        reset_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_reset_at
        ON rate_limit_buckets (reset_at);
    `);
  },
};

/**
 * Version 12: pending approvals for gated agentic write tools. A row stores the
 * exact tool name + arguments the model proposed; the action only executes when
 * the user approves, so a prompt-injected model cannot silently mutate notes.
 */
const agentToolApprovalsMigration: Migration = {
  version: 12,
  name: 'agent-tool-approvals',
  up: async (client) => {
    await client.query(`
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
    `);
  },
};

/**
 * Version 13: index notes by (user_id, notebook_id) for fast notebook filtering
 * and counts without altering any existing rows.
 */
const notesNotebookIndexMigration: Migration = {
  version: 13,
  name: 'notes-notebook-index',
  up: async (client) => {
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_notes_user_notebook
        ON notes (user_id, notebook_id);
    `);
  },
};

/**
 * Version 14: notebook-scoped AI chats. Adds `ai_chat_threads`, links chat
 * messages and compaction sessions to a thread, and moves every user's existing
 * conversation (messages + summary) onto their "All notebooks" thread.
 * Additive and idempotent: no chat rows are deleted or rewritten.
 */
const aiChatThreadsMigration: Migration = {
  version: 14,
  name: 'ai-chat-threads',
  up: async (client) => {
    await client.query(`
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
    `);
    // One fixed thread per user for the workspace and for Unfiled. Notebook
    // threads are unique per notebook; once a notebook is deleted its thread
    // (notebook_id NULL) is exempt so it can be kept as a previous chat.
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_chat_threads_fixed
        ON ai_chat_threads (user_id, kind)
        WHERE kind IN ('workspace', 'unfiled');
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_chat_threads_notebook
        ON ai_chat_threads (user_id, notebook_id)
        WHERE notebook_id IS NOT NULL;
    `);

    await client.query(`
      ALTER TABLE ai_chat_messages
        ADD COLUMN IF NOT EXISTS thread_id UUID REFERENCES ai_chat_threads(id) ON DELETE CASCADE;
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_chat_messages_thread
        ON ai_chat_messages (thread_id, created_at ASC);
    `);
    await client.query(`
      ALTER TABLE ai_chat_sessions
        ADD COLUMN IF NOT EXISTS thread_id UUID REFERENCES ai_chat_threads(id) ON DELETE CASCADE;
    `);

    // Backfill: each user's existing conversation becomes their "All notebooks" thread.
    await client.query(`
      INSERT INTO ai_chat_threads (user_id, kind, title)
      SELECT DISTINCT user_id, 'workspace', 'All notebooks'
      FROM (
        SELECT user_id FROM ai_chat_messages
        UNION
        SELECT user_id FROM ai_chat_sessions
      ) AS existing
      ON CONFLICT DO NOTHING;
    `);
    await client.query(`
      UPDATE ai_chat_messages AS m
      SET thread_id = t.id
      FROM ai_chat_threads AS t
      WHERE t.user_id = m.user_id AND t.kind = 'workspace' AND m.thread_id IS NULL;
    `);
    await client.query(`
      UPDATE ai_chat_sessions AS s
      SET thread_id = t.id
      FROM ai_chat_threads AS t
      WHERE t.user_id = s.user_id AND t.kind = 'workspace' AND s.thread_id IS NULL;
    `);

    // Compaction state is per thread now: one summary per thread instead of per user.
    await client.query(`ALTER TABLE ai_chat_sessions DROP CONSTRAINT IF EXISTS ai_chat_sessions_pkey;`);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_chat_sessions_thread
        ON ai_chat_sessions (thread_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_chat_sessions_user
        ON ai_chat_sessions (user_id);
    `);
  },
};

/**
 * Version 15: web search settings (Serper API key, encrypted at rest) for the
 * assistant's `web_search` / `fetch_web_page` tools. Additive: one singleton
 * settings row, no existing rows touched.
 */
const webSearchSettingsMigration: Migration = {
  version: 15,
  name: 'web-search-settings',
  up: async (client) => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS system_web_search_settings (
        id             INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        serper_api_key_enc TEXT,
        updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      INSERT INTO system_web_search_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
    `);
  },
};

/**
 * Version 16: Serper backup API keys for web search rotation (primary +
 * encrypted backup list, like the AI and transcription keys). Additive column.
 */
const webSearchBackupKeysMigration: Migration = {
  version: 16,
  name: 'web-search-backup-keys',
  up: async (client) => {
    await client.query(`
      ALTER TABLE system_web_search_settings
        ADD COLUMN IF NOT EXISTS serper_api_keys_enc TEXT;
    `);
  },
};

/**
 * Version 17: single-use password reset tokens (stored as SHA-256 hashes).
 * Additive: new table only, no existing rows touched.
 */
const passwordResetTokensMigration: Migration = {
  version: 17,
  name: 'password-reset-tokens',
  up: async (client) => {
    await client.query(`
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
    `);
  },
};

/**
 * Version 18: recoverable note deletion ("Trash"). A deleted note's body,
 * transcript, snapshots, attachment/audio blobs and flashcard links are stored
 * for 30 days so a wrong deletion can be undone. Additive: new tables only.
 */
const noteTrashMigration: Migration = {
  version: 18,
  name: 'note-trash',
  up: async (client) => {
    await client.query(`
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
    `);
  },
};

/**
 * Version 19: server-built preview stored with each pending write approval so
 * the user sees the exact note/event being changed (title, preview, word
 * count, flags, revision) and stale targets can be re-reviewed. Additive.
 */
const agentApprovalPreviewMigration: Migration = {
  version: 19,
  name: 'agent-approval-preview',
  up: async (client) => {
    await client.query(`
      ALTER TABLE agent_tool_approvals ADD COLUMN IF NOT EXISTS preview JSONB;
    `);
  },
};

/**
 * Version 20: shared model logo library. Model options reference logos by id
 * and the image data is stored once in system_ai_settings.logo_library so
 * reusing a logo across models does not duplicate storage. Additive.
 */
const aiLogoLibraryMigration: Migration = {
  version: 20,
  name: 'ai-logo-library',
  up: async (client) => {
    await client.query(`
      ALTER TABLE system_ai_settings
        ADD COLUMN IF NOT EXISTS logo_library JSONB NOT NULL DEFAULT '[]'::jsonb;
    `);
  },
};

/**
 * Version 21: Gemini text-to-speech voice settings for Study Mode audio
 * overviews. Uses the same Gemini API keys as live transcription. Additive.
 */
const geminiTtsSettingsMigration: Migration = {
  version: 21,
  name: 'gemini-tts-settings',
  up: async (client) => {
    await client.query(`
      ALTER TABLE system_transcription_settings
        ADD COLUMN IF NOT EXISTS gemini_tts_model TEXT NOT NULL DEFAULT 'gemini-2.5-flash-preview-tts',
        ADD COLUMN IF NOT EXISTS gemini_voice TEXT NOT NULL DEFAULT 'Kore';
    `);
  },
};

/**
 * Version 22: persisted Study Mode audio overviews (script + generated voice
 * audio bytes) so a generated overview survives reloads and is shared across
 * devices. Additive.
 */
const studyAudioOverviewsMigration: Migration = {
  version: 22,
  name: 'study-audio-overviews',
  up: async (client) => {
    await client.query(`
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
    `);
  },
};

/**
 * Version 23: admin user lifecycle and per-service access revocation.
 * - disabled_at / disabled_by / disabled_reason: disable an account without
 *   deleting its data; sessions are revoked and sign-in is blocked.
 * - disabled_services: service keys revoked for the user (empty = all allowed).
 * - last_login_at: last successful sign-in, shown in the admin console.
 */
const userLifecycleMigration: Migration = {
  version: 23,
  name: 'user-lifecycle',
  up: async (client) => {
    await client.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS disabled_by UUID REFERENCES users(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS disabled_reason TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS disabled_services TEXT[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
    `);
  },
};

/**
 * Version 24: two-factor authentication (RFC 6238 TOTP + hashed recovery codes).
 */
const userMfaMigration: Migration = {
  version: 24,
  name: 'user-mfa',
  up: async (client) => {
    await client.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS mfa_enabled BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS mfa_secret_enc TEXT,
        ADD COLUMN IF NOT EXISTS mfa_pending_secret_enc TEXT,
        ADD COLUMN IF NOT EXISTS mfa_recovery_hashes TEXT[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS mfa_last_totp_step BIGINT;
    `);
  },
};

/**
 * Version 25: per-user revocable MCP Personal Access Tokens (SHA-256 hashed).
 */
const userMcpTokensMigration: Migration = {
  version: 25,
  name: 'user-mcp-tokens',
  up: async (client) => {
    await client.query(`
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
    `);
  },
};

/**
 * Version 26: AI request health & usage telemetry (metadata only; no prompt/note bodies).
 */
const aiRequestLogsMigration: Migration = {
  version: 26,
  name: 'ai-request-logs',
  up: async (client) => {
    await client.query(`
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
    `);
  },
};

/**
 * Version 27: OAuth provider account links (Google & GitHub sign-in).
 */
const userOAuthAccountsMigration: Migration = {
  version: 27,
  name: 'user-oauth-accounts',
  up: async (client) => {
    await client.query(`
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
    `);
  },
};

const siteVisitsMigration: Migration = {
  version: 28,
  name: 'site-visits',
  up: async (client) => {
    await client.query(`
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
      CREATE INDEX IF NOT EXISTS idx_site_visits_created_at ON site_visits (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_site_visits_visitor_created ON site_visits (visitor_hash, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_site_visits_country_created ON site_visits (country, created_at DESC);
    `);
  },
};

const userFeedbackMigration: Migration = {
  version: 29,
  name: 'user-feedback',
  up: async (client) => {
    await client.query(`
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
      CREATE INDEX IF NOT EXISTS idx_user_feedback_created_at ON user_feedback (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_user_feedback_status_created ON user_feedback (status, created_at DESC);
    `);
  },
};

/**
 * Version 30: backup TTS providers (Fish Audio & ElevenLabs) for Study Mode
 * audio overviews when Gemini TTS is out of quota or unavailable.
 */
const backupTtsProvidersMigration: Migration = {
  version: 30,
  name: 'backup-tts-providers',
  up: async (client) => {
    await client.query(`
      ALTER TABLE system_transcription_settings
        ADD COLUMN IF NOT EXISTS fish_api_key_enc TEXT,
        ADD COLUMN IF NOT EXISTS fish_model TEXT NOT NULL DEFAULT 's1',
        ADD COLUMN IF NOT EXISTS fish_reference_id TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS elevenlabs_api_key_enc TEXT,
        ADD COLUMN IF NOT EXISTS elevenlabs_voice_id TEXT NOT NULL DEFAULT '21m00Tcm4TlvDq8ikWAM',
        ADD COLUMN IF NOT EXISTS elevenlabs_model_id TEXT NOT NULL DEFAULT 'eleven_multilingual_v2';
    `);
  },
};

/**
 * Version 31: multiple backup API keys for Fish Audio and ElevenLabs TTS
 * providers so each provider rotates keys automatically on quota/429/auth failure.
 */
const backupTtsMultiKeysMigration: Migration = {
  version: 31,
  name: 'backup-tts-multi-keys',
  up: async (client) => {
    await client.query(`
      ALTER TABLE system_transcription_settings
        ADD COLUMN IF NOT EXISTS fish_api_keys_enc TEXT,
        ADD COLUMN IF NOT EXISTS elevenlabs_api_keys_enc TEXT;
    `);
  },
};

/**
 * Version 32: admin-configurable TTS provider priority/failover order
 * (e.g. ["fish","elevenlabs","gemini"] to make Fish Audio primary).
 */
const ttsProviderOrderMigration: Migration = {
  version: 32,
  name: 'tts-provider-order',
  up: async (client) => {
    await client.query(`
      ALTER TABLE system_transcription_settings
        ADD COLUMN IF NOT EXISTS tts_provider_order JSONB NOT NULL DEFAULT '["gemini","fish","elevenlabs"]'::jsonb;
    `);
  },
};

/**
 * Version 33: outgoing email delivery logs (metadata only — never stores
 * email bodies, reset tokens, share URLs, or SMTP credentials) so admins
 * can see sent, failed, and skipped emails in Admin Console -> Email.
 */
const emailDeliveryLogsMigration: Migration = {
  version: 33,
  name: 'email-delivery-logs',
  up: async (client) => {
    await client.query(`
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
    `);
  },
};

/**
 * Version 34: configurable multi-key routing strategies (failover, sticky,
 * round_robin, random, least_used) for Web Search (Serper), AI Provider,
 * and Transcription/Voice (Gemini, Fish Audio, ElevenLabs).
 */
const apiKeyRotationStrategiesMigration: Migration = {
  version: 34,
  name: 'api-key-rotation-strategies',
  up: async (client) => {
    await client.query(`
      ALTER TABLE system_web_search_settings
        ADD COLUMN IF NOT EXISTS key_strategy TEXT NOT NULL DEFAULT 'failover';
      ALTER TABLE system_ai_settings
        ADD COLUMN IF NOT EXISTS api_key_strategy TEXT NOT NULL DEFAULT 'failover';
      ALTER TABLE system_ai_profiles
        ADD COLUMN IF NOT EXISTS api_key_strategy TEXT NOT NULL DEFAULT 'failover';
      ALTER TABLE system_transcription_settings
        ADD COLUMN IF NOT EXISTS gemini_key_strategy TEXT NOT NULL DEFAULT 'failover',
        ADD COLUMN IF NOT EXISTS fish_key_strategy TEXT NOT NULL DEFAULT 'failover',
        ADD COLUMN IF NOT EXISTS elevenlabs_key_strategy TEXT NOT NULL DEFAULT 'failover';
    `);
  },
};

export const MIGRATIONS: Migration[] = [
  baselineMigration,
  ragChunkHashingMigration,
  userFksMigration,
  snapshotsBoardsAuditMigration,
  transcriptionSettingsMigration,
  agentAndTranscriptionKeysMigration,
  modelDisplayNameMigration,
  chatAttachmentsMigration,
  aiModelLogoMigration,
  aiModelOptionsMigration,
  rateLimitBucketsMigration,
  agentToolApprovalsMigration,
  notesNotebookIndexMigration,
  aiChatThreadsMigration,
  webSearchSettingsMigration,
  webSearchBackupKeysMigration,
  passwordResetTokensMigration,
  noteTrashMigration,
  agentApprovalPreviewMigration,
  aiLogoLibraryMigration,
  geminiTtsSettingsMigration,
  studyAudioOverviewsMigration,
  userLifecycleMigration,
  userMfaMigration,
  userMcpTokensMigration,
  aiRequestLogsMigration,
  userOAuthAccountsMigration,
  siteVisitsMigration,
  userFeedbackMigration,
  backupTtsProvidersMigration,
  backupTtsMultiKeysMigration,
  ttsProviderOrderMigration,
  emailDeliveryLogsMigration,
  apiKeyRotationStrategiesMigration,
];

export const LATEST_MIGRATION_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

/**
 * Apply all pending migrations inside a transaction guarded by an advisory
 * lock, so multiple processes can start concurrently without racing.
 */
export async function runMigrations(client: PoolClient): Promise<void> {
  // Fast path: if schema_migrations already exists and all migrations are applied,
  // skip DDL and advisory locking so least-privileged app roles work cleanly and
  // serverless cold starts avoid unnecessary write transactions.
  try {
    const existsRes = await client.query<{ reg: string | null }>(
      `SELECT to_regclass('public.schema_migrations')::text AS reg`
    );
    if (existsRes.rows[0]?.reg) {
      const appliedRes = await client.query<{ version: number }>(
        `SELECT version FROM schema_migrations`
      );
      const applied = new Set(appliedRes.rows.map((r) => Number(r.version)));
      if (MIGRATIONS.every((m) => applied.has(m.version))) {
        return;
      }
    }
  } catch {
    // Fall through to full locked migration runner.
  }

  await client.query('BEGIN');
  try {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('folio_schema_migrations'))`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    INT PRIMARY KEY,
        name       TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const appliedRes = await client.query<{ version: number }>(
      `SELECT version FROM schema_migrations ORDER BY version ASC`
    );
    const applied = new Set(appliedRes.rows.map((r) => Number(r.version)));

    const ordered = [...MIGRATIONS].sort((a, b) => a.version - b.version);
    for (const migration of ordered) {
      if (applied.has(migration.version)) continue;
      await migration.up(client);
      await client.query(
        `INSERT INTO schema_migrations (version, name)
         VALUES ($1, $2)
         ON CONFLICT (version) DO NOTHING`,
        [migration.version, migration.name]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback errors; the original error is more useful
    }
    throw err;
  }
}
