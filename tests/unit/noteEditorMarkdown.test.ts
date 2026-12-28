import { describe, expect, it } from 'vitest';
import { Editor, getSchema } from '@tiptap/core';
import { buildNoteEditorExtensions } from '@/lib/editor/extensions';
import {
  parseMarkdownBlocks,
  parseMarkdownInline,
  parseMarkdownToDoc,
} from '@/lib/editor/markdownDoc';
import { extractTasks, extractWikiLinks } from '@/lib/parsers/noteParser';

const extensions = buildNoteEditorExtensions();
const schema = getSchema(extensions);

/** Parse stored Markdown into the editor document and serialize it back. */
function roundTrip(markdown: string): string {
  const editor = new Editor({
    extensions,
    content: parseMarkdownToDoc(markdown),
  });
  const out = editor.isEmpty ? '' : editor.getMarkdown();
  editor.destroy();
  return out;
}

/** Round-trip twice and return both outputs (must be stable). */
function roundTripTwice(markdown: string): { first: string; second: string } {
  const first = roundTrip(markdown);
  const second = roundTrip(first);
  return { first, second };
}

const CORPUS: Array<{ name: string; markdown: string }> = [
  { name: 'headings', markdown: '# H1\n\n## H2\n\n### H3\n\n#### H4' },
  { name: 'bold/italic/strike', markdown: 'Some **bold**, *italic*, ***both*** and ~~strike~~ text.' },
  { name: 'inline code', markdown: 'Run `npm test` before **pushing**.' },
  { name: 'fenced code', markdown: '```ts\nconst a = 1;\n```' },
  { name: 'link', markdown: 'See [docs](https://example.com/a "Title").' },
  { name: 'image', markdown: '![diagram](https://example.com/a.png)' },
  { name: 'wiki links', markdown: 'See [[Meeting Notes]] and [[Project Plan]].' },
  {
    name: 'task list with owner/due',
    markdown: '- [ ] Task @Owner due:2026-12-31\n- [x] Done item',
  },
  { name: 'bullet list', markdown: '- one\n- two\n  - nested' },
  { name: 'ordered list', markdown: '1. first\n2. second' },
  { name: 'blockquote', markdown: '> quoted line\n>\n> second paragraph' },
  {
    name: 'table',
    markdown: '| Name | Value |\n| --- | --- |\n| A | 1 |\n| B | 2 |',
  },
  { name: 'horizontal rule', markdown: 'Before\n\n---\n\nAfter' },
  { name: 'single newline break', markdown: 'line one\nline two' },
  {
    name: 'transcript lines',
    markdown: '[00:02] Ship mobile capture polish by Friday.\n\n[00:07] @Sarah to share Q4 metrics with design.',
  },
  {
    name: 'meeting template',
    markdown:
      '## Meeting Info\n- **Date:** 2026-01-01 at 10:00\n\n## Agenda\n- \n\n## Notes\n\n## Action Items\n- [ ] ',
  },
  {
    name: 'special characters',
    markdown: 'Special chars: a*b_c ~ d | e # f and [1] citation.',
  },
  { name: 'html-like text', markdown: '<b>html bold</b> and <span>span</span>' },
  { name: 'escaped brackets', markdown: 'Not a link \\[text\\] and \\*stars\\*.' },
];

describe('note editor markdown round-trip', () => {
  for (const { name, markdown } of CORPUS) {
    it(`keeps ${name} stable and schema-valid`, () => {
      const doc = parseMarkdownToDoc(markdown);
      expect(() => schema.nodeFromJSON(doc).check()).not.toThrow();
      const { first, second } = roundTripTwice(markdown);
      expect(second).toBe(first);
      expect(() => schema.nodeFromJSON(parseMarkdownToDoc(first)).check()).not.toThrow();
    });
  }

  it('preserves plain text through a round-trip', () => {
    const out = roundTrip('Plain text only, nothing special.');
    expect(out).toBe('Plain text only, nothing special.');
  });

  it('preserves headings, bold, tasks, tables, quotes, rules, images and wiki links', () => {
    const markdown = [
      '# Title',
      '',
      '## Section',
      '',
      'Some **bold** and *italic* text with a [link](https://example.com).',
      '',
      '- [ ] Task @Owner due:2026-12-31',
      '- [x] Done',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '> quote',
      '',
      '---',
      '',
      '![pic](https://example.com/a.png)',
      '',
      'See [[Other Note]].',
    ].join('\n');
    const out = roundTrip(markdown);
    expect(out).toContain('# Title');
    expect(out).toContain('## Section');
    expect(out).toContain('**bold**');
    expect(out).toContain('*italic*');
    expect(out).toContain('[link](https://example.com)');
    expect(out).toContain('- [ ] Task @Owner due:2026-12-31');
    expect(out).toContain('- [x] Done');
    expect(out).toContain('| A');
    expect(out).toContain('| --- |');
    expect(out).toContain('> quote');
    expect(out).toContain('---');
    expect(out).toContain('![pic](https://example.com/a.png)');
    expect(out).toContain('[[Other Note]]');
  });

  it('preserves tasks and wiki-links for the note parsers', () => {
    const markdown =
      '- [ ] Ship it @alice due:2026-12-31\n- [x] Done\n\nSee [[Roadmap]] and [[Meeting Notes]].';
    const beforeTasks = extractTasks(markdown);
    const beforeLinks = extractWikiLinks(markdown);
    const out = roundTrip(markdown);
    expect(extractTasks(out)).toEqual(beforeTasks);
    expect(extractWikiLinks(out)).toEqual(beforeLinks);
  });

  it('keeps [[Title]] inside code spans and fenced code as literal code', () => {
    const hasWikiLinkNode = (markdown: string): boolean => {
      const doc = schema.nodeFromJSON(parseMarkdownToDoc(markdown));
      let found = false;
      doc.descendants((node) => {
        if (node.type.name === 'wikiLink') found = true;
        return !found;
      });
      return found;
    };

    const inlineCode = roundTrip('See `[[Not A Link]]` here');
    expect(inlineCode).toBe('See `[[Not A Link]]` here');
    expect(hasWikiLinkNode(inlineCode)).toBe(false);

    const fenced = roundTrip('```\n[[Not A Link]]\n# not heading\n```');
    expect(fenced).toContain('[[Not A Link]]');
    expect(fenced).toContain('# not heading');
    expect(hasWikiLinkNode(fenced)).toBe(false);

    // A real wiki-link outside code still becomes a wikiLink node.
    expect(hasWikiLinkNode('See [[Real Link]]')).toBe(true);
  });

  it('serializes an empty note to an empty string', () => {
    expect(roundTrip('')).toBe('');
    expect(roundTrip('   \n  ')).toBe('');
  });

  it('never drops text for markdown that parses to an empty or invalid document', () => {
    for (const markdown of ['> ', '> > ', '- > ', '[ref]: https://example.com']) {
      const doc = parseMarkdownToDoc(markdown);
      expect(() => schema.nodeFromJSON(doc).check()).not.toThrow();
      const text = schema.nodeFromJSON(doc).textContent;
      expect(text.length).toBeGreaterThan(0);
      // The original text is kept verbatim when there is nothing to render.
      expect(text).toContain(markdown.trim());
    }
  });

  it('treats single newlines as visible line breaks', () => {
    const doc = schema.nodeFromJSON(parseMarkdownToDoc('line one\nline two'));
    const paragraph = doc.firstChild;
    expect(paragraph?.textContent).toBe('line oneline two');
    const out = roundTrip('line one\nline two');
    expect(out).toBe('line one  \nline two');
    expect(roundTrip(out)).toBe(out);
  });

  it('parses inserted markdown blocks and inline replacements', () => {
    const blocks = parseMarkdownBlocks('![file](https://example.com/a.png)');
    expect(blocks.length).toBe(1);
    expect(blocks[0].type.name).toBe('paragraph');
    expect(blocks[0].firstChild?.type.name).toBe('image');

    const inline = parseMarkdownInline('**Big**');
    expect(inline).toEqual([
      { type: 'text', text: 'Big', marks: [{ type: 'bold' }] },
    ]);
  });

  it('keeps inline images inside a paragraph', () => {
    const doc = schema.nodeFromJSON(parseMarkdownToDoc('Text ![alt](https://example.com/a.png) inline.'));
    expect(doc.firstChild?.type.name).toBe('paragraph');
    const image = doc.firstChild?.child(1);
    expect(image?.type.name).toBe('image');
    expect(image?.attrs.alt).toBe('alt');
    expect(roundTrip('Text ![alt](https://example.com/a.png) inline.')).toBe(
      'Text ![alt](https://example.com/a.png) inline.'
    );
  });
});
