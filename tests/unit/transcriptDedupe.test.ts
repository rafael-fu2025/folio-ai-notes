import { describe, expect, it } from 'vitest';
import {
  collapseRepeatedPhrases,
  compareTranscriptUpdate,
  deriveGeminiInterimDisplay,
  DICTATION_PAUSE_COMMIT_MS,
  endsWithTranscriptWords,
  isTranscriptDuplicate,
  reconcileDictationFinal,
  reconcileDictationInterim,
  shouldSkipDuplicateTranscript,
  stripDictationOverlap,
  transcriptTokenCount,
  TRANSCRIPT_DUPLICATE_WINDOW_MS,
  TRANSCRIPT_SHORT_REPEAT_WINDOW_MS,
} from '@/lib/transcriptDedupe';

describe('compareTranscriptUpdate', () => {
  it('reports new text when nothing was committed yet', () => {
    const res = compareTranscriptUpdate('', 'Hello there, how are you?');
    expect(res.kind).toBe('new');
    expect(res.committedText).toBe('Hello there, how are you?');
  });

  it('treats identical text with different punctuation/casing as a duplicate', () => {
    expect(compareTranscriptUpdate('Hello there, how are you?', 'hello there how are you').kind).toBe(
      'duplicate'
    );
  });

  it('returns only the new tail when the incoming text extends the committed text', () => {
    const res = compareTranscriptUpdate(
      'I know what I think of you.',
      'I know what I think of you. Sometimes I just want to see the ocean.'
    );
    expect(res.kind).toBe('extension');
    expect(res.deltaText).toBe('Sometimes I just want to see the ocean.');
    expect(res.committedText).toBe(
      'I know what I think of you. Sometimes I just want to see the ocean.'
    );
  });

  it('treats a trailing shorter hypothesis of an already-committed sentence as duplicate', () => {
    const res = compareTranscriptUpdate(
      'I know what I think of you. Sometimes I just want to see the ocean and the wonder of it all.',
      'I know what I think of you. Sometimes I just want to see the ocean'
    );
    expect(res.kind).toBe('duplicate');
  });

  it('treats a lightly revised revision of the same sentence as duplicate', () => {
    const res = compareTranscriptUpdate(
      'We shipped coober net ease today with the team',
      'We shipped kubernetes today with the team'
    );
    // 6 of 8 words shared -> similarity 0.75 >= threshold
    expect(res.kind).toBe('duplicate');
    expect(res.similarity).toBeGreaterThanOrEqual(0.75);
  });

  it('keeps genuinely new speech separate', () => {
    const res = compareTranscriptUpdate(
      'We shipped Kubernetes today.',
      'Tomorrow we should review the rollout plan with Alice.'
    );
    expect(res.kind).toBe('new');
  });
});

describe('isTranscriptDuplicate', () => {
  it('flags exact, cumulative, and covered text', () => {
    expect(isTranscriptDuplicate('the quick brown fox', 'The quick brown fox!')).toBe(true);
    expect(
      isTranscriptDuplicate('the quick brown fox', 'the quick brown fox jumps over the lazy dog')
    ).toBe(false);
    expect(
      isTranscriptDuplicate(
        'the quick brown fox jumps over the lazy dog',
        'the quick brown fox'
      )
    ).toBe(true);
  });
});

describe('shouldSkipDuplicateTranscript', () => {
  it('skips a duplicate inside the dedupe window', () => {
    expect(
      shouldSkipDuplicateTranscript(
        'I know what I think of you. Sometimes I just want to see the ocean.',
        'I know what I think of you. Sometimes I just want to see the ocean',
        1500
      )
    ).toBe(true);
  });

  it('does not skip a duplicate after the dedupe window', () => {
    expect(
      shouldSkipDuplicateTranscript(
        'I know what I think of you.',
        'I know what I think of you.',
        TRANSCRIPT_DUPLICATE_WINDOW_MS + 1000
      )
    ).toBe(false);
  });

  it('allows short utterances to repeat after the short window', () => {
    expect(shouldSkipDuplicateTranscript('Yes.', 'Yes.', 2000)).toBe(true);
    expect(
      shouldSkipDuplicateTranscript('Yes.', 'Yes.', TRANSCRIPT_SHORT_REPEAT_WINDOW_MS + 500)
    ).toBe(false);
  });

  it('never skips genuinely different text', () => {
    expect(
      shouldSkipDuplicateTranscript('We shipped Kubernetes today.', 'Let us review the budget.', 1000)
    ).toBe(false);
  });
});

describe('deriveGeminiInterimDisplay', () => {
  it('hides a trailing hypothesis that repeats the committed final', () => {
    expect(
      deriveGeminiInterimDisplay(
        'I know what I think of you. Sometimes I just want to see the ocean.',
        'I know what I think of you. Sometimes I just want to see'
      )
    ).toEqual({ display: '', duplicate: true });
  });

  it('shows only the unseen tail when an interim extends the committed text', () => {
    expect(
      deriveGeminiInterimDisplay('We shipped Kubernetes today.', 'We shipped Kubernetes today. Next up')
    ).toEqual({ display: 'Next up', duplicate: false });
  });

  it('shows full interim text when nothing is committed yet', () => {
    expect(deriveGeminiInterimDisplay('', 'Hello there')).toEqual({
      display: 'Hello there',
      duplicate: false,
    });
  });
});

describe('collapseRepeatedPhrases', () => {
  it('collapses three or more repeats of a one-word or multi-word phrase to one occurrence', () => {
    expect(collapseRepeatedPhrases('I see the see the see the see the ocean')).toBe(
      'I see the ocean'
    );
    expect(collapseRepeatedPhrases('I see it see it see it ocean')).toBe('I see it ocean');
  });

  it('collapses repeated multi-word phrases', () => {
    expect(collapseRepeatedPhrases('I want to see the see the see the ocean')).toBe(
      'I want to see the ocean'
    );
  });

  it('keeps intentional two-word repetitions and normal text unchanged', () => {
    expect(collapseRepeatedPhrases('It was very very good')).toBe('It was very very good');
    expect(collapseRepeatedPhrases('Hello, is it me you are looking for?')).toBe(
      'Hello, is it me you are looking for?'
    );
  });

  it('handles the reported fast-speech sentence', () => {
    const raw =
      'I know what I think of you. Sometimes I just want to see the times that I see the see the see the see the ocean and the wonder of';
    const cleaned = collapseRepeatedPhrases(raw);
    expect(cleaned).toContain('that I see the ocean');
    expect(cleaned).not.toContain('see the see the see the');
  });
});

describe('transcriptTokenCount', () => {
  it('counts words ignoring punctuation', () => {
    expect(transcriptTokenCount('Hello, world!')).toBe(2);
    expect(transcriptTokenCount('   ')).toBe(0);
  });
});

describe('stripDictationOverlap', () => {
  it('strips a re-emitted lower-case tail after a sentence', () => {
    expect(
      stripDictationOverlap('The second sentence comes after a long pause.', ' pause. The third')
    ).toBe('The third');
    expect(
      stripDictationOverlap('Can you also send the agenda to everyone on the team?', ' team? I think')
    ).toBe('I think');
  });

  it('keeps a genuinely new capitalized sentence that shares trailing words', () => {
    expect(
      stripDictationOverlap('Can you also send the agenda to everyone on the team?', 'The team is ready.')
    ).toBe('The team is ready.');
    expect(stripDictationOverlap('We shipped today.', 'We shipped it fast.')).toBe('We shipped it fast.');
  });

  it('strips a re-emitted whole sentence even when capitalized', () => {
    expect(
      stripDictationOverlap(
        'We need to schedule the meeting for tomorrow morning.',
        'We need to schedule the meeting for tomorrow morning. Can you send the agenda?'
      )
    ).toBe('Can you send the agenda?');
  });

  it('returns incoming text unchanged when nothing was committed', () => {
    expect(stripDictationOverlap('', 'Hello there')).toBe('Hello there');
  });
});

describe('reconcileDictationInterim', () => {
  it('extends a cumulative hypothesis without committing', () => {
    expect(reconcileDictationInterim('We need to', 'We need to schedule', 200, '')).toEqual({
      commit: null,
      pending: 'We need to schedule',
    });
  });

  it('commits the previous sentence when a new hypothesis restarts after a pause', () => {
    const res = reconcileDictationInterim(
      'First sentence is complete.',
      'Second sentence',
      1500,
      ''
    );
    expect(res.commit).toBe('First sentence is complete.');
    expect(res.pending).toBe('Second sentence');
  });

  it('commits the previous sentence when the hypothesis restarted and the previous one ended a sentence', () => {
    const res = reconcileDictationInterim(
      'First sentence is complete.',
      'Second sentence',
      100,
      ''
    );
    expect(res.commit).toBe('First sentence is complete.');
    expect(res.pending).toBe('Second sentence');
  });

  it('commits a partial previous hypothesis when the pause gap exceeds the threshold', () => {
    const res = reconcileDictationInterim('We need to schedule the', 'Can you send it', DICTATION_PAUSE_COMMIT_MS + 10, '');
    expect(res.commit).toBe('We need to schedule the');
    expect(res.pending).toBe('Can you send it');
  });

  it('replaces a mid-utterance revision without committing a fragment', () => {
    const res = reconcileDictationInterim('We need to sched', 'We need to schedule', 100, '');
    expect(res.commit).toBeNull();
    expect(res.pending).toBe('We need to schedule');
  });

  it('keeps the richer hypothesis when the server sends a shorter trailing preview', () => {
    const res = reconcileDictationInterim('We need to schedule the meeting', 'We need to schedule', 200, '');
    expect(res.commit).toBeNull();
    expect(res.pending).toBe('We need to schedule the meeting');
  });

  it('strips repeated words from a new hypothesis already committed in the input', () => {
    const res = reconcileDictationInterim(
      '',
      'pause. The third sentence',
      100,
      'The second sentence comes after a long pause.'
    );
    expect(res.commit).toBeNull();
    expect(res.pending).toBe('The third sentence');
  });
});

describe('reconcileDictationFinal', () => {
  it('appends a genuinely new final', () => {
    expect(reconcileDictationFinal('', 'Second sentence', 'Second sentence arrives here.')).toEqual({
      commit: 'Second sentence arrives here.',
    });
  });

  it('does not re-append a final that is already committed', () => {
    expect(
      reconcileDictationFinal('First sentence is complete.', '', 'First sentence is complete.')
    ).toEqual({ commit: null });
  });

  it('only appends the unseen tail of a cumulative final', () => {
    expect(
      reconcileDictationFinal(
        'We need to schedule the meeting for tomorrow morning.',
        '',
        'We need to schedule the meeting for tomorrow morning. Can you send the agenda?'
      )
    ).toEqual({ commit: 'Can you send the agenda?' });
  });

  it('keeps the live hypothesis casing when the final is identically worded but lower-cased', () => {
    expect(
      reconcileDictationFinal('', 'Need to schedule the meeting for tomorrow morning.', 'need to schedule the meeting for tomorrow morning.')
    ).toEqual({ commit: 'Need to schedule the meeting for tomorrow morning.' });
  });

  it('keeps the richer live hypothesis when the final drops a leading word', () => {
    expect(
      reconcileDictationFinal(
        '',
        'The first sentence is about project planning.',
        'First sentence is about project planning.'
      )
    ).toEqual({ commit: 'The first sentence is about project planning.' });
  });

  it('keeps a richer pending preview when the final has the same words with less punctuation', () => {
    expect(
      reconcileDictationFinal('Earlier.', 'Next up: the roadmap.', 'Next up the roadmap')
    ).toEqual({ commit: 'Next up: the roadmap.' });
  });
});

describe('endsWithTranscriptWords', () => {
  it('matches ignoring case and punctuation', () => {
    expect(endsWithTranscriptWords('Hello, world!', 'world')).toBe(true);
    expect(endsWithTranscriptWords('Hello, world!', 'hello world')).toBe(true);
    expect(endsWithTranscriptWords('Hello, world!', 'universe')).toBe(false);
    expect(endsWithTranscriptWords('', 'anything')).toBe(false);
  });
});
