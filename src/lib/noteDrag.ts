/**
 * Payload for dragging a note row onto a notebook in the sidebar.
 * A custom MIME type keeps note drags distinct from file drops, so the
 * editor and chat composer file drop zones never react to them.
 */
export const NOTE_DRAG_MIME = 'application/x-folio-note-id';

/** The slice of DataTransfer these helpers need, so tests can pass plain objects. */
export interface DragDataTransfer {
  types: readonly string[] | DOMStringList;
  setData(type: string, data: string): void;
  getData(type: string): string;
}

export function setNoteDragData(dt: Pick<DragDataTransfer, 'setData'>, noteId: string): void {
  dt.setData(NOTE_DRAG_MIME, noteId);
}

export function hasNoteDrag(dt: { types: readonly string[] | DOMStringList }): boolean {
  for (const type of Array.from(dt.types)) {
    if (type === NOTE_DRAG_MIME) return true;
  }
  return false;
}

export function readNoteDragId(dt: Pick<DragDataTransfer, 'getData'>): string | null {
  const id = dt.getData(NOTE_DRAG_MIME);
  return id ? id : null;
}
