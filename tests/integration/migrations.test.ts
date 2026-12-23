import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { ensureDatabaseReady, getPool } from '@/lib/db';

const hasDatabase = Boolean((process.env.DATABASE_URL || '').trim());

const describeDb = hasDatabase ? describe : describe.skip;

describeDb('versioned database migrations', () => {
  let pool: Pool;

  beforeAll(async () => {
    await ensureDatabaseReady();
    // Calling twice must be a no-op (process cache + applied versions).
    await ensureDatabaseReady();
    pool = getPool();
  }, 30000);

  afterAll(async () => {
    if (!pool) return;
    await pool.end();
    const g = globalThis as unknown as {
      folioPgPool?: Pool;
      folioSchemaReady?: Promise<void>;
    };
    g.folioPgPool = undefined;
    g.folioSchemaReady = undefined;
  });

  it('records migration versions 1-10 in schema_migrations', async () => {
    const res = await pool.query<{ version: number; name: string }>(
      `SELECT version, name FROM schema_migrations ORDER BY version ASC`
    );
    const byVersion = new Map(res.rows.map((r) => [Number(r.version), r.name]));
    expect(byVersion.get(1)).toBe('baseline');
    expect(byVersion.get(2)).toBe('rag-chunk-hashing');
    expect(byVersion.get(3)).toBe('user-fks');
    expect(byVersion.get(4)).toBe('snapshots-boards-audit-share-expiry');
    expect(byVersion.get(5)).toBe('transcription-settings');
    expect(byVersion.get(6)).toBe('agent-tools-transcription-keys');
    expect(byVersion.get(7)).toBe('ai-model-display-name');
    expect(byVersion.get(8)).toBe('chat-attachments');
    expect(byVersion.get(9)).toBe('ai-model-logo');
    expect(byVersion.get(10)).toBe('ai-model-options');
  });

  it('creates all expected tables', async () => {
    const expected = [
      'users',
      'user_sessions',
      'notebooks',
      'notes',
      'note_links',
      'note_chunks',
      'tasks',
      'transcript_segments',
      'audio_recordings',
      'attachments',
      'calendar_events',
      'note_snapshots',
      'ai_settings',
      'ai_recipes',
      'action_proposals',
      'system_ai_settings',
      'system_ai_profiles',
      'system_transcription_settings',
      'ai_chat_sessions',
      'ai_chat_messages',
      'chat_attachments',
      'flashcards',
      'whiteboard_boards',
      'audit_logs',
      'schema_migrations',
    ];
    const res = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = current_schema() AND table_name = ANY($1::text[])`,
      [expected]
    );
    const present = new Set(res.rows.map((r) => r.table_name));
    for (const table of expected) {
      expect(present.has(table), `missing table ${table}`).toBe(true);
    }
  });

  it('applies column additions from migrations 2-4', async () => {
    const columns = async (table: string) => {
      const res = await pool.query<{ column_name: string; data_type: string; udt_name: string }>(
        `SELECT column_name, data_type, udt_name
         FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = $1`,
        [table]
      );
      return new Map(res.rows.map((r) => [r.column_name, r]));
    };

    const noteChunkCols = await columns('note_chunks');
    expect(noteChunkCols.has('content_hash')).toBe(true);
    expect(noteChunkCols.has('embedding_model')).toBe(true);
    expect(noteChunkCols.has('embedding_dim')).toBe(true);
    // Untyped vector (no fixed dimension typmod)
    const embeddingCol = noteChunkCols.get('embedding');
    expect(embeddingCol?.udt_name).toBe('vector');

    const embeddingType = await pool.query<{ formatted: string }>(
      `SELECT format_type(a.atttypid, a.atttypmod) AS formatted
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = current_schema() AND c.relname = 'note_chunks' AND a.attname = 'embedding'`
    );
    expect(embeddingType.rows[0]?.formatted).toBe('vector');

    const noteCols = await columns('notes');
    expect(noteCols.has('is_private')).toBe(true);
    expect(noteCols.has('share_token')).toBe(true);
    expect(noteCols.has('share_expires_at')).toBe(true);

    const snapshotCols = await columns('note_snapshots');
    expect(snapshotCols.has('metadata')).toBe(true);

    const settingsCols = await columns('system_ai_settings');
    expect(settingsCols.has('api_keys_enc')).toBe(true);
    expect(settingsCols.has('active_profile_id')).toBe(true);
    expect(settingsCols.has('model_display_name')).toBe(true);
    expect(settingsCols.has('model_logo')).toBe(true);
    expect(settingsCols.has('models')).toBe(true);

    const profileCols = await columns('system_ai_profiles');
    expect(profileCols.has('model_display_name')).toBe(true);
    expect(profileCols.has('model_logo')).toBe(true);
    expect(profileCols.has('models')).toBe(true);

    const chatMessageCols = await columns('ai_chat_messages');
    expect(chatMessageCols.has('tool_calls')).toBe(true);
    expect(chatMessageCols.has('thinking')).toBe(true);
    expect(chatMessageCols.has('attachments')).toBe(true);

    const chatAttachmentCols = await columns('chat_attachments');
    expect(chatAttachmentCols.has('extracted_text')).toBe(true);
    expect(chatAttachmentCols.has('data')).toBe(true);

    const transcriptionCols = await columns('system_transcription_settings');
    expect(transcriptionCols.has('gemini_api_keys_enc')).toBe(true);
  });

  it('has unique note_chunks index and no fixed-dim HNSW index', async () => {
    const idx = await pool.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes
       WHERE schemaname = current_schema() AND tablename = 'note_chunks'`
    );
    const names = new Set(idx.rows.map((r) => r.indexname));
    expect(names.has('idx_note_chunks_note_chunk')).toBe(true);
    expect(names.has('idx_note_chunks_embedding')).toBe(false);
    const uniqueIdx = idx.rows.find((r) => r.indexname === 'idx_note_chunks_note_chunk');
    expect(uniqueIdx?.indexdef.toLowerCase()).toContain('unique');
    expect(uniqueIdx?.indexdef).toContain('(note_id, chunk_index)');
  });

  it('enforces user foreign keys and attachment cascade', async () => {
    const fks = await pool.query<{
      table_name: string;
      constraint_name: string;
      delete_rule: string;
      referenced_table: string;
    }>(
      `SELECT tc.table_name, tc.constraint_name, rc.delete_rule,
              ccu.table_name AS referenced_table
       FROM information_schema.table_constraints tc
       JOIN information_schema.constraint_column_usage ccu
         ON ccu.constraint_name = tc.constraint_name AND ccu.constraint_schema = tc.constraint_schema
       JOIN information_schema.referential_constraints rc
         ON rc.constraint_name = tc.constraint_name AND rc.constraint_schema = tc.constraint_schema
       WHERE tc.constraint_type = 'FOREIGN KEY'
         AND tc.table_schema = current_schema()
         AND tc.constraint_name LIKE 'fk_%_user'
         AND ccu.table_name = 'users'`
    );
    const userTablesWithFk = new Set(fks.rows.map((r) => r.table_name));
    for (const table of [
      'notebooks',
      'notes',
      'note_links',
      'note_chunks',
      'tasks',
      'transcript_segments',
      'audio_recordings',
      'attachments',
      'calendar_events',
      'note_snapshots',
      'ai_recipes',
      'action_proposals',
      'ai_chat_sessions',
      'ai_chat_messages',
      'chat_attachments',
      'flashcards',
      'ai_settings',
    ]) {
      expect(userTablesWithFk.has(table), `missing user FK on ${table}`).toBe(true);
      const fk = fks.rows.find((r) => r.table_name === table);
      expect(fk?.delete_rule).toBe('CASCADE');
    }

    const attachFk = await pool.query<{ delete_rule: string }>(
      `SELECT rc.delete_rule
       FROM information_schema.table_constraints tc
       JOIN information_schema.constraint_column_usage ccu
         ON ccu.constraint_name = tc.constraint_name AND ccu.constraint_schema = tc.constraint_schema
       JOIN information_schema.referential_constraints rc
         ON rc.constraint_name = tc.constraint_name AND rc.constraint_schema = tc.constraint_schema
       WHERE tc.table_schema = current_schema()
         AND tc.table_name = 'attachments'
         AND tc.constraint_type = 'FOREIGN KEY'
         AND ccu.table_name = 'notes'`
    );
    expect(attachFk.rows.length).toBe(1);
    expect(attachFk.rows[0]?.delete_rule).toBe('CASCADE');
  });

  it('ensures the local owner row exists', async () => {
    const ownerId = process.env.FOLIO_USER_ID || '00000000-0000-0000-0000-000000000001';
    const res = await pool.query<{ id: string; role: string }>(
      `SELECT id, role FROM users WHERE id = $1`,
      [ownerId]
    );
    expect(res.rows[0]?.role).toBe('owner');
  });
});
