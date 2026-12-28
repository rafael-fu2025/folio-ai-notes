import { describe, expect, it } from 'vitest';
import { NOTE_DRAG_MIME, hasNoteDrag, readNoteDragId, setNoteDragData } from '@/lib/noteDrag';

/** Minimal DataTransfer stand-in: a MIME type -> data map. */
function fakeDataTransfer(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get types() {
      return Array.from(store.keys());
    },
    setData(type: string, data: string) {
      store.set(type, data);
    },
    getData(type: string) {
      return store.get(type) ?? '';
    },
  };
}

describe('note drag payload', () => {
  it('writes and reads the note id under the custom MIME type', () => {
    const dt = fakeDataTransfer();
    setNoteDragData(dt, 'note-123');
    expect(hasNoteDrag(dt)).toBe(true);
    expect(readNoteDragId(dt)).toBe('note-123');
    expect(dt.types).toEqual([NOTE_DRAG_MIME]);
  });

  it('is distinct from file drops so upload zones ignore it', () => {
    const files = fakeDataTransfer({ Files: '' });
    expect(hasNoteDrag(files)).toBe(false);
    expect(readNoteDragId(files)).toBeNull();
  });

  it('returns null when the payload is empty', () => {
    expect(hasNoteDrag(fakeDataTransfer())).toBe(false);
    expect(readNoteDragId(fakeDataTransfer())).toBeNull();
  });
});
