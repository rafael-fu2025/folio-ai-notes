import { describe, expect, it } from 'vitest';
import {
  createThinkStreamState,
  feedThinkStream,
  flushThinkStream,
  stripThinkTags,
  type ThinkStreamState,
} from '@/lib/ai/thinking';

function streamAll(chunks: string[]): { visible: string; thinking: string } {
  const state: ThinkStreamState = createThinkStreamState();
  let visible = '';
  let thinking = '';
  for (const chunk of chunks) {
    const out = feedThinkStream(state, chunk);
    visible += out.visible;
    thinking += out.thinking;
  }
  const rest = flushThinkStream(state);
  return { visible: visible + rest.visible, thinking: thinking + rest.thinking };
}

describe('thinking stream splitter', () => {
  it('passes plain text through unchanged', () => {
    const state = createThinkStreamState();
    expect(feedThinkStream(state, 'Hello world')).toEqual({
      visible: 'Hello world',
      thinking: '',
    });
    expect(flushThinkStream(state)).toEqual({ visible: '', thinking: '' });
    expect(streamAll(['Hello ', 'world'])).toEqual({ visible: 'Hello world', thinking: '' });
  });

  it('splits a complete think block from visible text', () => {
    expect(stripThinkTags('<think>reasoning here</think>Answer text')).toEqual({
      visible: 'Answer text',
      thinking: 'reasoning here',
    });
  });

  it('handles think tags split across chunk boundaries', () => {
    const chunks = ['<thi', 'nk>Let me ', 'think</th', 'ink>Final ', 'answer'];
    expect(streamAll(chunks)).toEqual({
      visible: 'Final answer',
      thinking: 'Let me think',
    });
  });

  it('handles multiple think blocks and interleaved text', () => {
    expect(stripThinkTags('A<think>one</think>B<think>two</think>C')).toEqual({
      visible: 'ABC',
      thinking: 'onetwo',
    });
    const chunks = ['A<think>o', 'ne</think>B<thin', 'k>two</think>C'];
    expect(streamAll(chunks)).toEqual({ visible: 'ABC', thinking: 'onetwo' });
  });

  it('treats an unclosed think tag at end-of-stream as thinking', () => {
    expect(stripThinkTags('Answer<think>still reasoning')).toEqual({
      visible: 'Answer',
      thinking: 'still reasoning',
    });
    expect(streamAll(['Answer<think>still ', 'reasoning'])).toEqual({
      visible: 'Answer',
      thinking: 'still reasoning',
    });
  });

  it('does not leak a partial tag prefix at end-of-stream', () => {
    expect(stripThinkTags('Hello <thi')).toEqual({ visible: 'Hello <thi', thinking: '' });
    expect(streamAll(['Hello <thi'])).toEqual({ visible: 'Hello <thi', thinking: '' });
  });

  it('preserves angle-bracket text that is not a think tag', () => {
    expect(stripThinkTags('a < b and <strong>bold</strong>')).toEqual({
      visible: 'a < b and <strong>bold</strong>',
      thinking: '',
    });
    expect(streamAll(['a < b and <str', 'ong>bold</strong>'])).toEqual({
      visible: 'a < b and <strong>bold</strong>',
      thinking: '',
    });
  });

  it('handles empty deltas', () => {
    const state = createThinkStreamState();
    expect(feedThinkStream(state, '')).toEqual({ visible: '', thinking: '' });
    expect(flushThinkStream(state)).toEqual({ visible: '', thinking: '' });
  });
});
