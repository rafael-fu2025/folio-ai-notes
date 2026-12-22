import { describe, expect, it } from 'vitest';
import {
  createSpeechActivityState,
  resetSpeechActivity,
  SPEECH_HOLD_MS,
  SPEECH_ONSET_FACTOR,
  SPEECH_ONSET_FRAMES,
  updateSpeechActivity,
} from '@/lib/speechActivity';

describe('speechActivity debounce', () => {
  it('starts idle and ignores background noise around the threshold', () => {
    const state = createSpeechActivityState();
    const threshold = 0.01;
    // Noise just around the base threshold must not flip the indicator.
    for (let i = 0; i < 50; i++) {
      expect(updateSpeechActivity(state, threshold * 0.9, i * 100, threshold)).toBe(false);
      expect(updateSpeechActivity(state, threshold, i * 100 + 50, threshold)).toBe(false);
    }
    expect(state.speaking).toBe(false);
  });

  it('requires consecutive onset frames before switching to speaking', () => {
    const state = createSpeechActivityState();
    const threshold = 0.01;
    const loud = threshold * SPEECH_ONSET_FACTOR * 1.5;
    // One isolated spike never triggers speaking.
    expect(updateSpeechActivity(state, loud, 0, threshold)).toBe(false);
    expect(updateSpeechActivity(state, 0, 100, threshold)).toBe(false);
    expect(updateSpeechActivity(state, loud, 200, threshold)).toBe(false);
    expect(updateSpeechActivity(state, 0, 300, threshold)).toBe(false);

    // Consecutive voiced frames trigger speaking.
    for (let i = 0; i < SPEECH_ONSET_FRAMES; i++) {
      updateSpeechActivity(state, loud, 400 + i * 50, threshold);
    }
    expect(state.speaking).toBe(true);
  });

  it('holds speaking across short pauses, then drops after the hold period', () => {
    const state = createSpeechActivityState();
    const threshold = 0.01;
    const loud = threshold * SPEECH_ONSET_FACTOR * 2;
    const t0 = 1000;
    for (let i = 0; i < SPEECH_ONSET_FRAMES; i++) {
      updateSpeechActivity(state, loud, t0 + i * 50, threshold);
    }
    expect(state.speaking).toBe(true);
    const lastVoiceAt = t0 + (SPEECH_ONSET_FRAMES - 1) * 50;

    // Silence briefly: still speaking during the hold window.
    let t = t0 + SPEECH_ONSET_FRAMES * 50;
    while (t < lastVoiceAt + SPEECH_HOLD_MS - 20) {
      expect(updateSpeechActivity(state, 0, t, threshold)).toBe(true);
      t += 50;
    }
    // Once the hold elapses, speaking turns off.
    expect(updateSpeechActivity(state, 0, lastVoiceAt + SPEECH_HOLD_MS + 1, threshold)).toBe(false);
    expect(state.speaking).toBe(false);
  });

  it('resets cleanly between recordings', () => {
    const state = createSpeechActivityState();
    const threshold = 0.01;
    const loud = threshold * SPEECH_ONSET_FACTOR * 2;
    for (let i = 0; i < SPEECH_ONSET_FRAMES; i++) {
      updateSpeechActivity(state, loud, i * 50, threshold);
    }
    expect(state.speaking).toBe(true);
    resetSpeechActivity(state);
    expect(state).toEqual({ speaking: false, lastVoiceAt: 0, aboveFrames: 0 });
  });
});
