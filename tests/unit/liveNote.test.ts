import { describe, expect, it } from 'vitest';
import {
  LIVE_NOTE_SYSTEM_PROMPT,
  appendRawTranscriptContent,
  buildLiveNotePrompt,
  composeLiveNoteContent,
  extractOpenAiText,
  finalizeLiveNoteContent,
  formatRawTranscriptLine,
} from '@/lib/ai/liveNote';
import { aiLiveNoteSchema } from '@/lib/validation';

describe('buildLiveNotePrompt', () => {
  it('includes the title, existing draft, transcript, and append-only instructions', () => {
    const prompt = buildLiveNotePrompt({
      title: 'Team Sync',
      existingContent: '## Typed notes\n- ship Friday',
      transcript: [
        { speaker: 'Alice', start_ms: 0, end_ms: 3000, text: 'We decided to launch on Monday.' },
        { speaker: 'You', start_ms: 3000, end_ms: 5000, text: 'I will update the docs.' },
      ],
    });
    expect(prompt.system).toBe(LIVE_NOTE_SYSTEM_PROMPT);
    expect(prompt.system).toContain('APPEND');
    expect(prompt.system).toContain('## Live Notes');
    expect(prompt.context).toContain('# Team Sync');
    expect(prompt.context).toContain('ship Friday');
    expect(prompt.context).toContain('[00:00] Alice: We decided to launch on Monday.');
    expect(prompt.context).toContain('[00:03] You: I will update the docs.');
    expect(prompt.user).toContain('Append only the new Markdown notes');
  });

  it('keeps the latest transcript tail when input exceeds the context budget', () => {
    const many = Array.from({ length: 800 }, (_, i) => ({
      speaker: 'Speaker',
      start_ms: i * 1000,
      end_ms: (i + 1) * 1000,
      text: `line-${i}-${'x'.repeat(40)}`,
    }));
    const prompt = buildLiveNotePrompt({
      title: 'Long meeting',
      existingContent: 'old',
      transcript: many,
    });
    expect(prompt.context.length).toBeLessThanOrEqual(24_000);
    expect(prompt.context).toContain('line-799');
    expect(prompt.context).not.toContain('line-0-');
  });
});

describe('live note content helpers', () => {
  it('adds a single Live Notes heading and preserves existing content', () => {
    expect(composeLiveNoteContent('', '## Live Notes\n- point')).toBe(
      '## Live Notes\n\n- point'
    );
    expect(composeLiveNoteContent('Typed note\n', '- point')).toBe(
      'Typed note\n\n## Live Notes\n\n- point'
    );
    // Model accidentally repeats the heading: never append a second one.
    expect(
      composeLiveNoteContent('Typed\n\n## Live Notes\n\n- one', '## Live Notes\n- two')
    ).toBe('Typed\n\n## Live Notes\n\n- one\n\n- two');
  });

  it('finalizes fragments: trims code fences, single heading, ignores empty/no-op replies', () => {
    expect(
      finalizeLiveNoteContent('Typed', '```markdown\n## Live Notes\n- point\n```')
    ).toBe('Typed\n\n## Live Notes\n\n- point\n');
    expect(finalizeLiveNoteContent('Typed\n\n## Live Notes\n\n- one', '- two')).toBe(
      'Typed\n\n## Live Notes\n\n- one\n\n- two\n'
    );
    expect(finalizeLiveNoteContent('Typed', '   ')).toBe('Typed');
    expect(finalizeLiveNoteContent('Typed', '<!-- no-new-notes -->')).toBe('Typed');
    expect(finalizeLiveNoteContent('Typed', 'No new notes.')).toBe('Typed');
  });

  it('extracts text from string and multipart OpenAI content', () => {
    expect(extractOpenAiText('hello')).toBe('hello');
    expect(
      extractOpenAiText([
        { type: 'text', text: 'hello ' },
        { type: 'text', text: 'world' },
      ])
    ).toBe('hello world');
    expect(extractOpenAiText(null)).toBe('');
  });
});

describe('aiLiveNoteSchema', () => {
  it('requires a valid noteId and bounds optional content', () => {
    const id = '00000000-0000-0000-0000-000000000002';
    expect(aiLiveNoteSchema.safeParse({ noteId: id }).success).toBe(true);
    expect(
      aiLiveNoteSchema.safeParse({ noteId: id, content: '## Live Notes\n- hi' }).success
    ).toBe(true);
    expect(aiLiveNoteSchema.safeParse({ noteId: 'nope' }).success).toBe(false);
    expect(
      aiLiveNoteSchema.safeParse({ noteId: id, content: 'x'.repeat(2_000_001) }).success
    ).toBe(false);
  });
});

describe('raw transcript note helpers', () => {
  it('formats timestamp on the left and omits default You: label', () => {
    expect(formatRawTranscriptLine({ time: '01:05', speaker: 'You', text: 'Hello world' })).toBe(
      '[01:05] Hello world'
    );
    expect(formatRawTranscriptLine({ startMs: 65_000, speaker: 'Alice', text: 'Testing' })).toBe(
      '[01:05] Alice: Testing'
    );
    expect(formatRawTranscriptLine({ time: '00:00', text: '   ' })).toBe('');
  });

  it('appends raw transcript lines under a single ## Transcript heading', () => {
    const first = appendRawTranscriptContent('', [
      { time: '00:02', speaker: 'You', text: 'First turn.' },
    ]);
    expect(first).toBe('## Transcript\n\n[00:02] First turn.');

    const second = appendRawTranscriptContent(first, [
      { time: '00:09', speaker: 'You', text: 'Second turn.' },
    ]);
    expect(second).toBe(
      '## Transcript\n\n[00:02] First turn.\n\n[00:09] Second turn.'
    );

    const withNotes = appendRawTranscriptContent('My manual notes', [
      { time: '00:00', speaker: 'You', text: 'Spoken line.' },
    ]);
    expect(withNotes).toBe('My manual notes\n\n## Transcript\n\n[00:00] Spoken line.');
  });
});
