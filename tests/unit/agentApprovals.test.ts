import { describe, expect, it } from 'vitest';
import {
  APPROVAL_REQUIRED_TOOLS,
  extractConfirmationText,
  getApprovalMode,
  toolRequiresApproval,
} from '@/lib/ai/agentApprovals';

describe('getApprovalMode', () => {
  it('defaults to all write tools gated (F-10)', () => {
    expect(getApprovalMode({} as unknown as NodeJS.ProcessEnv)).toBe('all');
    expect(getApprovalMode({ FOLIO_AGENT_WRITE_APPROVAL: 'weird' } as unknown as NodeJS.ProcessEnv)).toBe(
      'all'
    );
  });

  it('parses explicit modes', () => {
    expect(getApprovalMode({ FOLIO_AGENT_WRITE_APPROVAL: 'off' } as unknown as NodeJS.ProcessEnv)).toBe('off');
    expect(getApprovalMode({ FOLIO_AGENT_WRITE_APPROVAL: 'all' } as unknown as NodeJS.ProcessEnv)).toBe('all');
    expect(
      getApprovalMode({ FOLIO_AGENT_WRITE_APPROVAL: 'destructive' } as unknown as NodeJS.ProcessEnv)
    ).toBe('destructive');
  });
});

describe('toolRequiresApproval', () => {
  it('gates all write tools by default and keeps read tools ungated', () => {
    for (const name of [
      'delete_note',
      'replace_note_content',
      'update_note',
      'delete_calendar_event',
      'update_calendar_event',
      'create_note',
      'append_to_note',
      'add_flashcards',
      'create_calendar_event',
    ]) {
      expect(toolRequiresApproval(name, {} as unknown as NodeJS.ProcessEnv), name).toBe(true);
    }
    for (const name of ['search_notes', 'get_note', 'list_notes']) {
      expect(toolRequiresApproval(name, {} as unknown as NodeJS.ProcessEnv), name).toBe(false);
    }
    expect(APPROVAL_REQUIRED_TOOLS.size).toBeGreaterThan(0);
  });

  it('gates only destructive/overwriting tools in "destructive" mode', () => {
    const env = { FOLIO_AGENT_WRITE_APPROVAL: 'destructive' } as unknown as NodeJS.ProcessEnv;
    expect(toolRequiresApproval('delete_note', env)).toBe(true);
    expect(toolRequiresApproval('create_note', env)).toBe(false);
    expect(toolRequiresApproval('append_to_note', env)).toBe(false);
  });

  it('gates nothing when mode is off', () => {
    const env = { FOLIO_AGENT_WRITE_APPROVAL: 'off' } as unknown as NodeJS.ProcessEnv;
    expect(toolRequiresApproval('delete_note', env)).toBe(false);
    expect(toolRequiresApproval('replace_note_content', env)).toBe(false);
  });
});

describe('extractConfirmationText', () => {
  it('prefers a message field from tool output JSON', () => {
    expect(extractConfirmationText(JSON.stringify({ message: 'Note deleted.' }))).toBe(
      'Note deleted.'
    );
  });

  it('falls back safely on malformed or message-less output', () => {
    expect(extractConfirmationText('not json')).toBe('Action completed.');
    expect(extractConfirmationText(JSON.stringify({ ok: true }))).toBe('Action completed.');
  });
});
