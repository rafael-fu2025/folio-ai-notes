import { describe, expect, it } from 'vitest';
import {
  buildTranscriptCorrectionPrompt,
  MAX_CORRECTION_SEGMENTS,
  parseTranscriptCorrections,
  TRANSCRIPT_CORRECTION_SYSTEM_PROMPT,
} from '@/lib/ai/transcriptCorrections';

describe('buildTranscriptCorrectionPrompt', () => {
  it('numbers segments, includes speaker/time, and delimits the note body as untrusted', () => {
    const prompt = buildTranscriptCorrectionPrompt({
      title: '  Weekly Sync  ',
      content: 'Discussed the Kubernetes rollout with Alice.',
      segments: [
        { speaker: 'Alice', startMs: 0, text: 'We shipped coober net ease today' },
        { speaker: 'You', startMs: 65_000, text: 'Great, next up is Big Query' },
      ],
    });
    expect(prompt.system).toBe(TRANSCRIPT_CORRECTION_SYSTEM_PROMPT);
    expect(prompt.system).toContain('Return ONLY a JSON object');
    expect(prompt.context).toContain('NOTE TITLE: Weekly Sync');
    expect(prompt.context).toContain('---BEGIN NOTE BODY---');
    expect(prompt.context).toContain('---END NOTE BODY---');
    expect(prompt.context).toContain('[0] [00:00] Alice: We shipped coober net ease today');
    expect(prompt.context).toContain('[1] [01:05] You: Great, next up is Big Query');
  });

  it('caps the note body and number of segments sent to the model', () => {
    const many = Array.from({ length: MAX_CORRECTION_SEGMENTS + 10 }, (_, i) => ({
      speaker: 'You',
      startMs: i * 1000,
      text: `line ${i}`,
    }));
    const prompt = buildTranscriptCorrectionPrompt({
      title: '',
      content: 'x'.repeat(50_000),
      segments: many,
    });
    expect(prompt.context).toContain('NOTE TITLE: Untitled');
    expect(prompt.context).not.toContain(`[${MAX_CORRECTION_SEGMENTS}]`);
    expect(prompt.context).toContain(`[${MAX_CORRECTION_SEGMENTS - 1}]`);
    expect(prompt.context.length).toBeLessThan(50_000);
  });

  it('handles an empty note body and skips blank segments', () => {
    const prompt = buildTranscriptCorrectionPrompt({
      title: 'Notes',
      content: '   ',
      segments: [
        { speaker: '', startMs: 0, text: '   ' },
        { speaker: 'You', startMs: 1000, text: 'hello there' },
      ],
    });
    expect(prompt.context).toContain('(The note body is empty.)');
    expect(prompt.context).not.toContain('[0] ');
    expect(prompt.context).toContain('You: hello there');
  });
});

describe('parseTranscriptCorrections', () => {
  const segments = [
    { text: 'We shipped coober net ease today' },
    { text: 'Great, next up is Big Query' },
    { text: 'Already accurate sentence.' },
  ];

  it('parses an object with a corrections array', () => {
    const raw = JSON.stringify({
      corrections: [
        { index: 0, corrected: 'We shipped Kubernetes today', reason: 'product name' },
        { index: 1, corrected: 'Great, next up is BigQuery', reason: 'product name' },
      ],
    });
    expect(parseTranscriptCorrections(raw, segments)).toEqual([
      { index: 0, corrected: 'We shipped Kubernetes today', reason: 'product name' },
      { index: 1, corrected: 'Great, next up is BigQuery', reason: 'product name' },
    ]);
  });

  it('accepts fenced JSON and a bare array', () => {
    const fenced = '```json\n{"corrections":[{"index":0,"corrected":"We shipped Kubernetes today"}]}\n```';
    expect(parseTranscriptCorrections(fenced, segments)).toEqual([
      { index: 0, corrected: 'We shipped Kubernetes today' },
    ]);
    const bare = JSON.stringify([{ index: 1, corrected: 'Great, next up is BigQuery' }]);
    expect(parseTranscriptCorrections(bare, segments)).toEqual([
      { index: 1, corrected: 'Great, next up is BigQuery' },
    ]);
  });

  it('drops unchanged, out-of-range, duplicate, and malformed entries', () => {
    const raw = JSON.stringify({
      corrections: [
        { index: 2, corrected: 'Already accurate sentence.' }, // unchanged
        { index: 9, corrected: 'Out of range' }, // out of range
        { index: -1, corrected: 'Negative' }, // out of range
        { index: 0, corrected: 'First fix' },
        { index: 0, corrected: 'Duplicate index' }, // first wins
        { index: 1.5, corrected: 'Not an integer' }, // malformed
        { index: '0', corrected: 'String index' }, // malformed
        { index: 1, corrected: '   ' }, // blank
        null,
      ],
    });
    expect(parseTranscriptCorrections(raw, segments)).toEqual([
      { index: 0, corrected: 'First fix' },
    ]);
  });

  it('returns an empty list for non-JSON or unrecognized payloads', () => {
    expect(parseTranscriptCorrections('not json at all', segments)).toEqual([]);
    expect(parseTranscriptCorrections('', segments)).toEqual([]);
    expect(parseTranscriptCorrections('{"foo":"bar"}', segments)).toEqual([]);
    expect(parseTranscriptCorrections(JSON.stringify({ corrections: [] }), segments)).toEqual([]);
  });

  it('sorts corrections by index and trims text', () => {
    const raw = JSON.stringify({
      corrections: [
        { index: 1, corrected: '  Fixed one  ' },
        { index: 0, corrected: '  Fixed zero  ' },
      ],
    });
    expect(parseTranscriptCorrections(raw, segments)).toEqual([
      { index: 0, corrected: 'Fixed zero' },
      { index: 1, corrected: 'Fixed one' },
    ]);
  });
});
