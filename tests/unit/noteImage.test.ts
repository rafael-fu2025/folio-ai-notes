import { describe, expect, it } from 'vitest';
import { Editor, getSchema } from '@tiptap/core';
import { buildNoteEditorExtensions } from '@/lib/editor/extensions';
import { parseMarkdownBlocks, parseMarkdownToDoc } from '@/lib/editor/markdownDoc';
import {
  imageWidthCss,
  normalizeImageAlign,
  normalizeImageLink,
  normalizeImageWidth,
  parseImageHtmlElement,
  serializeImageMarkdown,
} from '@/lib/editor/imageAttrs';

const extensions = buildNoteEditorExtensions();
const schema = getSchema(extensions);

function roundTrip(markdown: string, twice = true): string {
  const render = (md: string): string => {
    const editor = new Editor({ extensions, content: parseMarkdownToDoc(md) });
    const out = editor.isEmpty ? '' : editor.getMarkdown();
    editor.destroy();
    return out;
  };
  const first = render(markdown);
  return twice ? render(first) : first;
}

interface FoundImage {
  attrs: Record<string, unknown>;
  marks: readonly unknown[];
}

function firstImage(markdown: string): FoundImage | null {
  const doc = schema.nodeFromJSON(parseMarkdownToDoc(markdown));
  const holder: { found: FoundImage | null } = { found: null };
  doc.descendants((node) => {
    if (holder.found) return false;
    if (node.type.name === 'image') {
      holder.found = { attrs: node.attrs, marks: node.marks };
      return false;
    }
    return true;
  });
  return holder.found;
}

describe('note image attribute helpers', () => {
  it('normalizes widths to percent or pixel values', () => {
    expect(normalizeImageWidth('50%')).toBe('50%');
    expect(normalizeImageWidth(' 25 % ')).toBe('25%');
    expect(normalizeImageWidth(320)).toBe('320');
    expect(normalizeImageWidth('320px')).toBe('320');
    expect(normalizeImageWidth('auto')).toBeNull();
    expect(normalizeImageWidth('')).toBeNull();
    expect(normalizeImageWidth('9999%')).toBe('100%');
    expect(normalizeImageWidth(5)).toBe('40');
    expect(imageWidthCss('50%')).toBe('50%');
    expect(imageWidthCss('320')).toBe('320px');
    expect(imageWidthCss(null)).toBeNull();
  });

  it('normalizes alignment', () => {
    expect(normalizeImageAlign('center')).toBe('center');
    expect(normalizeImageAlign('RIGHT')).toBe('right');
    expect(normalizeImageAlign('middle')).toBeNull();
  });

  it('rejects unsafe link schemes and prefixes bare domains', () => {
    expect(normalizeImageLink('javascript:alert(1)')).toBeNull();
    expect(normalizeImageLink('java\nscript:alert(1)')).toBeNull();
    expect(normalizeImageLink('data:text/html,<script>')).toBeNull();
    expect(normalizeImageLink('https://example.com/page')).toBe('https://example.com/page');
    expect(normalizeImageLink('example.com/page')).toBe('https://example.com/page');
    expect(normalizeImageLink('/notes/123')).toBe('/notes/123');
    expect(normalizeImageLink('mailto:hi@example.com')).toBe('mailto:hi@example.com');
    expect(normalizeImageLink('')).toBeNull();
  });

  it('serializes markdown/HTML and parses it back', () => {
    const attrs = {
      src: '/api/attachments/abc',
      alt: 'A "photo"',
      title: null,
      width: '50%',
      height: null,
      align: 'center' as const,
      link: 'https://example.com',
    };
    const serialized = serializeImageMarkdown(attrs);
    expect(serialized).toBe(
      '<a href="https://example.com"><img src="/api/attachments/abc" alt="A &quot;photo&quot;" width="50%" data-align="center" /></a>'
    );
    expect(parseImageHtmlElement(serialized)).toEqual(attrs);
  });
});

describe('editor image markdown round-trip', () => {
  it('keeps a plain Markdown image unchanged', () => {
    expect(roundTrip('![diagram](https://example.com/a.png)')).toBe(
      '![diagram](https://example.com/a.png)'
    );
  });

  it('keeps a captioned image unchanged', () => {
    expect(roundTrip('![diagram](https://example.com/a.png "Figure 1")')).toBe(
      '![diagram](https://example.com/a.png "Figure 1")'
    );
  });

  it('keeps an inline image inside a paragraph', () => {
    const md = 'Text ![alt](https://example.com/a.png) inline.';
    expect(roundTrip(md)).toBe(md);
    expect(firstImage(md)?.attrs.alt).toBe('alt');
  });

  it('keeps a linked Markdown image unchanged', () => {
    const md = '[![alt](https://example.com/a.png)](https://example.com/page)';
    expect(roundTrip(md)).toBe(md);
    expect(firstImage(md)?.attrs.link).toBe('https://example.com/page');
  });

  it('parses and serializes a resized, aligned image stored as HTML', () => {
    const md = '<img src="/api/attachments/123e4567-e89b-12d3-a456-426614174000" alt="photo" width="50%" data-align="center" />';
    const img = firstImage(md);
    expect(img?.attrs.src).toBe('/api/attachments/123e4567-e89b-12d3-a456-426614174000');
    expect(img?.attrs.width).toBe('50%');
    expect(img?.attrs.align).toBe('center');
    expect(roundTrip(md)).toBe(md);
  });

  it('round-trips a linked, resized image inside surrounding text', () => {
    const md =
      'Before <a href="https://example.com"><img src="https://example.com/a.png" alt="pic" width="320" data-align="right" /></a> after';
    const img = firstImage(md);
    expect(img?.attrs.width).toBe('320');
    expect(img?.attrs.align).toBe('right');
    expect(img?.attrs.link).toBe('https://example.com');
    expect(roundTrip(md)).toBe(md);
  });

  it('keeps a standalone HTML image on its own block', () => {
    const md = 'Intro\n\n<img src="/api/attachments/x.png" alt="pic" width="75%" data-align="left" />\n\nOutro';
    const out = roundTrip(md);
    expect(out).toBe(md);
    const doc = schema.nodeFromJSON(parseMarkdownToDoc(out));
    const blocks: string[] = [];
    doc.forEach((n) => blocks.push(n.type.name));
    expect(blocks).toEqual(['paragraph', 'paragraph', 'paragraph']);
  });

  it('parses inserted HTML image markdown blocks', () => {
    const blocks = parseMarkdownBlocks(
      '<img src="https://example.com/a.png" alt="pic" width="50%" data-align="center" />'
    );
    expect(blocks.length).toBe(1);
    expect(blocks[0].type.name).toBe('paragraph');
    expect(blocks[0].firstChild?.type.name).toBe('image');
    expect(blocks[0].firstChild?.attrs.width).toBe('50%');
  });

  it('does not turn unsafe HTML into an image node', () => {
    const doc = schema.nodeFromJSON(
      parseMarkdownToDoc('<img src="javascript:alert(1)" alt="bad" />')
    );
    let imageCount = 0;
    doc.descendants((n) => {
      if (n.type.name === 'image') imageCount += 1;
      return true;
    });
    expect(imageCount).toBe(0);
  });
});
