import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { buildNoteEditorExtensions } from '@/lib/editor/extensions';
import { parseMarkdownToDoc } from '@/lib/editor/markdownDoc';
import {
  deleteImageNode,
  findImageAtDomNode,
  getSelectedImageNode,
  selectImageNode,
  updateImageNode,
} from '@/lib/editor/imageEditing';

const extensions = buildNoteEditorExtensions();

function makeEditor(markdown: string): Editor {
  return new Editor({ extensions, content: parseMarkdownToDoc(markdown) });
}

function findImagePos(editor: Editor): number {
  let pos = -1;
  editor.state.doc.descendants((node, p) => {
    if (pos === -1 && node.type.name === 'image') pos = p;
    return pos === -1;
  });
  return pos;
}

describe('imageEditing helpers', () => {
  it('selects, updates and deletes an image in place', () => {
    const ed = makeEditor('Before ![alt](https://example.com/a.png) after');
    const pos = findImagePos(ed);
    expect(selectImageNode(ed, pos)).toBe(true);
    expect(getSelectedImageNode(ed)?.attrs.src).toBe('https://example.com/a.png');

    expect(updateImageNode(ed, pos, { align: 'center', width: '50%' })).toBe(true);
    expect(getSelectedImageNode(ed)?.attrs.align).toBe('center');
    expect(ed.getMarkdown()).toBe(
      'Before <img src="https://example.com/a.png" alt="alt" width="50%" data-align="center" /> after'
    );

    // Unsafe links are rejected and leave the image unlinked.
    expect(updateImageNode(ed, pos, { link: 'javascript:alert(1)' })).toBe(true);
    expect(getSelectedImageNode(ed)?.attrs.link).toBeNull();

    expect(updateImageNode(ed, pos, { link: 'https://example.com/page' })).toBe(true);
    expect(getSelectedImageNode(ed)?.attrs.link).toBe('https://example.com/page');
    expect(ed.getMarkdown()).toContain('<a href="https://example.com/page">');

    expect(deleteImageNode(ed, pos)).toBe(true);
    expect(ed.getMarkdown()).toBe('Before  after');
    ed.destroy();
  });

  it('resets presentation attributes back to plain Markdown', () => {
    const ed = makeEditor('![alt](https://example.com/a.png)');
    const pos = findImagePos(ed);
    selectImageNode(ed, pos);
    updateImageNode(ed, pos, { width: '50%', align: 'right' });
    expect(ed.getMarkdown()).toBe(
      '<img src="https://example.com/a.png" alt="alt" width="50%" data-align="right" />'
    );
    updateImageNode(ed, pos, { width: null, align: null, link: null });
    expect(ed.getMarkdown()).toBe('![alt](https://example.com/a.png)');
    ed.destroy();
  });

  it('changing width clears a stored height to keep the aspect ratio', () => {
    const ed = makeEditor('![alt](https://example.com/a.png)');
    const pos = findImagePos(ed);
    selectImageNode(ed, pos);
    updateImageNode(ed, pos, { width: '320', height: '200' });
    expect(getSelectedImageNode(ed)?.attrs.height).toBe('200');
    updateImageNode(ed, pos, { width: '480' });
    expect(getSelectedImageNode(ed)?.attrs.width).toBe('480');
    expect(getSelectedImageNode(ed)?.attrs.height).toBeNull();
    ed.destroy();
  });

  it('ignores positions that are not image nodes', () => {
    const ed = makeEditor('Just text');
    expect(selectImageNode(ed, 1)).toBe(false);
    expect(updateImageNode(ed, 1, { width: '50%' })).toBe(false);
    expect(deleteImageNode(ed, 1)).toBe(false);
    expect(getSelectedImageNode(ed)).toBeNull();
    ed.destroy();
  });

  it('findImageAtDomNode returns null for targets outside the document', () => {
    const ed = makeEditor('![alt](https://example.com/a.png)');
    expect(findImageAtDomNode(ed, null)).toBeNull();
    ed.destroy();
  });
});
