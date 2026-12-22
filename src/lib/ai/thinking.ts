/**
 * Streaming `<think>…</think>` splitter.
 *
 * Reasoning models sometimes stream their chain of thought inside `<think>`
 * tags before the visible answer. This module separates those streams while
 * tolerating tag prefixes that span chunk boundaries (e.g. `<thi` then `nk>`).
 * State is a plain object so the splitter is pure and unit-testable.
 */

export const THINK_OPEN_TAG = '<think>';
export const THINK_CLOSE_TAG = '</think>';

export interface ThinkStreamState {
  /** True while inside a `<think>…</think>` block. */
  inThink: boolean;
  /** Characters held back because they may start a tag split across chunks. */
  pending: string;
}

export interface ThinkStreamOutput {
  /** Incremental visible (answer) text to append. */
  visible: string;
  /** Incremental thinking (reasoning) text to append. */
  thinking: string;
}

export function createThinkStreamState(): ThinkStreamState {
  return { inThink: false, pending: '' };
}

/**
 * Length of the longest suffix of `text` that is a proper prefix of `tag`.
 * Holding these characters back prevents a split tag from leaking into output.
 */
function heldPrefixLength(text: string, tag: string): number {
  const max = Math.min(text.length, tag.length - 1);
  for (let len = max; len > 0; len--) {
    if (text.endsWith(tag.slice(0, len))) return len;
  }
  return 0;
}

/**
 * Feed one streaming delta into the splitter.
 * Mutates `state.pending` / `state.inThink` and returns incremental fragments
 * (append them to your visible/thinking buffers).
 */
export function feedThinkStream(state: ThinkStreamState, delta: string): ThinkStreamOutput {
  let visible = '';
  let thinking = '';
  if (!delta) return { visible, thinking };
  state.pending += delta;

  for (;;) {
    const tag = state.inThink ? THINK_CLOSE_TAG : THINK_OPEN_TAG;
    const idx = state.pending.indexOf(tag);

    if (idx !== -1) {
      const before = state.pending.slice(0, idx);
      if (state.inThink) thinking += before;
      else visible += before;
      state.inThink = !state.inThink;
      state.pending = state.pending.slice(idx + tag.length);
      continue;
    }

    const hold = heldPrefixLength(state.pending, tag);
    const safeLength = state.pending.length - hold;
    if (safeLength > 0) {
      const safe = state.pending.slice(0, safeLength);
      if (state.inThink) thinking += safe;
      else visible += safe;
    }
    state.pending = hold > 0 ? state.pending.slice(safeLength) : '';
    break;
  }

  return { visible, thinking };
}

/**
 * Flush the splitter at end-of-stream.
 * An unclosed `<think>` block's pending text is emitted as thinking; any held
 * partial tag outside a think block is emitted as visible text.
 */
export function flushThinkStream(state: ThinkStreamState): ThinkStreamOutput {
  const pending = state.pending;
  state.pending = '';
  if (!pending) return { visible: '', thinking: '' };
  if (state.inThink) return { visible: '', thinking: pending };
  return { visible: pending, thinking: '' };
}

/**
 * Split a complete (non-streaming) string into visible and thinking parts.
 * Handles multiple blocks and unclosed think tags.
 */
export function stripThinkTags(text: string): ThinkStreamOutput {
  const state = createThinkStreamState();
  const first = feedThinkStream(state, text || '');
  const rest = flushThinkStream(state);
  return {
    visible: first.visible + rest.visible,
    thinking: first.thinking + rest.thinking,
  };
}
