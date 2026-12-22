/**
 * Debounced speech-activity tracking for UI indicators.
 *
 * Raw per-buffer RMS fluctuates around the voice threshold even in a silent
 * room, which made the "Hearing you… / Listening…" label and level meter
 * flicker every audio frame. This state machine adds onset hysteresis
 * (several consecutive frames above the onset threshold) and a hold period
 * (stay "speaking" briefly after the last voiced frame) so the indicator is
 * stable.
 */

export interface SpeechActivityState {
  speaking: boolean;
  /** Timestamp of the last frame classified as voiced. */
  lastVoiceAt: number;
  /** Consecutive frames above the onset threshold. */
  aboveFrames: number;
}

export const SPEECH_ONSET_FACTOR = 1.6;
export const SPEECH_ONSET_FRAMES = 2;
export const SPEECH_HOLD_MS = 650;

export function createSpeechActivityState(): SpeechActivityState {
  return { speaking: false, lastVoiceAt: 0, aboveFrames: 0 };
}

export interface SpeechActivityOptions {
  /** Multiplier applied to the noise threshold before a frame counts as voiced. */
  onsetFactor?: number;
  /** Consecutive voiced frames required to switch to speaking. */
  onsetFrames?: number;
  /** Time to stay in the speaking state after the last voiced frame. */
  holdMs?: number;
}

/**
 * Feed one RMS frame into the state machine. Mutates `state` and returns the
 * new stable speaking flag.
 */
export function updateSpeechActivity(
  state: SpeechActivityState,
  rms: number,
  now: number,
  threshold: number,
  opts: SpeechActivityOptions = {}
): boolean {
  const onsetFactor = opts.onsetFactor ?? SPEECH_ONSET_FACTOR;
  const onsetFrames = opts.onsetFrames ?? SPEECH_ONSET_FRAMES;
  const holdMs = opts.holdMs ?? SPEECH_HOLD_MS;
  const onset = Math.max(0.001, threshold) * onsetFactor;

  if (rms >= onset) {
    state.aboveFrames += 1;
    state.lastVoiceAt = now;
    if (!state.speaking && state.aboveFrames >= onsetFrames) {
      state.speaking = true;
    }
    return state.speaking;
  }

  state.aboveFrames = 0;
  if (state.speaking && now - state.lastVoiceAt >= holdMs) {
    state.speaking = false;
  }
  return state.speaking;
}

export function resetSpeechActivity(state: SpeechActivityState): void {
  state.speaking = false;
  state.lastVoiceAt = 0;
  state.aboveFrames = 0;
}
