import type { Editor } from '@tiptap/core';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import {
  imageAttrsFromNodeAttrs,
  normalizeImageAlign,
  normalizeImageHeight,
  normalizeImageLink,
  normalizeImageWidth,
  type NoteImageAttrs,
} from './imageAttrs';

export interface SelectedImage {
  pos: number;
  attrs: NoteImageAttrs;
}

export type ImageAttrPatch = Partial<
  Pick<NoteImageAttrs, 'src' | 'alt' | 'title' | 'width' | 'height' | 'align' | 'link'>
>;

function imageNodeAt(editor: Editor, pos: number) {
  if (!Number.isFinite(pos) || pos < 0) return null;
  const node = editor.state.doc.nodeAt(pos);
  if (!node || node.type.name !== 'image') return null;
  return node;
}

/** The image node currently selected with a NodeSelection, if any. */
export function getSelectedImageNode(editor: Editor): SelectedImage | null {
  const sel = editor.state.selection;
  if (!(sel instanceof NodeSelection)) return null;
  const node = imageNodeAt(editor, sel.from);
  if (!node) return null;
  return { pos: sel.from, attrs: imageAttrsFromNodeAttrs(node.attrs) };
}

/** Find the image node owning a DOM element inside its node view. */
export function findImageAtDomNode(
  editor: Editor,
  target: HTMLElement | null
): SelectedImage | null {
  if (!target) return null;
  const host = target.closest('[data-note-image-node]') as HTMLElement | null;
  if (!host) return null;
  let found: SelectedImage | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found) return false;
    if (node.type.name !== 'image') return true;
    const dom = editor.view.nodeDOM(pos);
    if (dom === host || (dom instanceof HTMLElement && dom.contains(host))) {
      found = { pos, attrs: imageAttrsFromNodeAttrs(node.attrs) };
      return false;
    }
    return true;
  });
  return found;
}

export function selectImageNode(editor: Editor, pos: number): boolean {
  if (!imageNodeAt(editor, pos)) return false;
  try {
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos))
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Update attributes of the image node at `pos` and keep it selected.
 * Changing the width clears any stored height so the image keeps its ratio.
 */
export function updateImageNode(editor: Editor, pos: number, patch: ImageAttrPatch): boolean {
  const node = imageNodeAt(editor, pos);
  if (!node) return false;
  const current = imageAttrsFromNodeAttrs(node.attrs);
  const merged: NoteImageAttrs = {
    ...current,
    ...(patch.width !== undefined ? { height: null } : {}),
  };
  if (patch.src !== undefined) merged.src = String(patch.src).trim() || current.src;
  if (patch.alt !== undefined) merged.alt = String(patch.alt ?? '');
  if (patch.title !== undefined) merged.title = patch.title ? String(patch.title) : null;
  if (patch.width !== undefined) merged.width = normalizeImageWidth(patch.width);
  if (patch.height !== undefined) merged.height = normalizeImageHeight(patch.height);
  if (patch.align !== undefined) merged.align = normalizeImageAlign(patch.align);
  if (patch.link !== undefined) merged.link = patch.link ? normalizeImageLink(patch.link) : null;
  if (!merged.src) return false;
  try {
    const tr = editor.state.tr.setNodeMarkup(pos, undefined, { ...merged });
    tr.setSelection(NodeSelection.create(tr.doc, pos));
    editor.view.dispatch(tr);
    return true;
  } catch {
    return false;
  }
}

/** Delete the image node at `pos`, placing the caret where it was. */
export function deleteImageNode(editor: Editor, pos: number): boolean {
  const node = imageNodeAt(editor, pos);
  if (!node) return false;
  try {
    const { state, view } = editor;
    const tr = state.tr.delete(pos, pos + node.nodeSize);
    const safePos = Math.max(0, Math.min(pos, tr.doc.content.size));
    tr.setSelection(TextSelection.near(tr.doc.resolve(safePos)));
    view.dispatch(tr);
    return true;
  } catch {
    return false;
  }
}
