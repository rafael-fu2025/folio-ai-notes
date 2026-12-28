import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  remarkLineBreaks,
  remarkShareAttachments,
  remarkWikiLinks,
  rewriteShareAttachmentUrl,
} from '@/lib/shareMarkdown';

function render(markdown: string, shareToken = 'abcDEF1234567890'): string {
  return renderToStaticMarkup(
    React.createElement(
      Markdown,
      {
        remarkPlugins: [
          remarkGfm,
          remarkLineBreaks,
          remarkWikiLinks,
          [remarkShareAttachments, { shareToken }],
        ],
      },
      markdown
    )
  );
}

const ATTACHMENT_ID = '123e4567-e89b-12d3-a456-426614174000';

describe('shared note markdown rendering', () => {
  it('renders bold, italic, links, code, lists, tables and quotes as HTML', () => {
    const html = render(
      'Some **bold** and *italic* and [link](https://example.com) and `code`.\n\n- bullet\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n> quote'
    );
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>italic</em>');
    expect(html).toContain('<a href="https://example.com">link</a>');
    expect(html).toContain('<code>code</code>');
    expect(html).toContain('<li>bullet</li>');
    expect(html).toContain('<table>');
    expect(html).toContain('<blockquote>');
    expect(html).not.toContain('**bold**');
  });

  it('renders task lists as disabled checkboxes', () => {
    const html = render('- [ ] open task\n- [x] done task');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('checked');
    expect(html).toContain('open task');
    expect(html).not.toContain('- [ ]');
  });

  it('turns single newlines into visible line breaks', () => {
    const html = render('line one\nline two');
    expect(html).toContain('<br/>');
    expect(html).toContain('line one');
    expect(html).toContain('line two');
  });

  it('renders wiki-links as styled spans but keeps code spans literal', () => {
    const html = render('See [[Meeting Notes]] and `[[Not A Link]]`.');
    expect(html).toContain('<span class="wiki-link">Meeting Notes</span>');
    expect(html).toContain('<code>[[Not A Link]]</code>');
    expect(html).not.toContain('<span class="wiki-link">Not A Link</span>');
  });

  it('keeps raw HTML escaped (no script injection)', () => {
    const html = render('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>');
    expect(html).not.toContain('<script>');
    // Raw HTML is rendered as escaped text, never as live tags/attributes.
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('blocks javascript: links', () => {
    const html = render('[click](javascript:alert(1))');
    expect(html).not.toContain('javascript:alert');
  });

  it('rewrites attachment URLs to the share-scoped public route', () => {
    const html = render(
      `![img](/api/attachments/${ATTACHMENT_ID})\n\n[doc](/api/attachments/${ATTACHMENT_ID})`
    );
    expect(html).toContain(`/api/share/abcDEF1234567890/attachments/${ATTACHMENT_ID}`);
    expect(html).not.toContain('src="/api/attachments/');
    expect(html).not.toContain('href="/api/attachments/');
  });

  it('rewriteShareAttachmentUrl handles relative, suffix and non-attachment URLs', () => {
    expect(
      rewriteShareAttachmentUrl(`/api/attachments/${ATTACHMENT_ID.toUpperCase()}`, 'abcDEF1234567890')
    ).toBe(`/api/share/abcDEF1234567890/attachments/${ATTACHMENT_ID}`);
    expect(
      rewriteShareAttachmentUrl(`/api/attachments/${ATTACHMENT_ID}?download=1`, 'abcDEF1234567890')
    ).toBe(`/api/share/abcDEF1234567890/attachments/${ATTACHMENT_ID}?download=1`);
    // Absolute URLs (same-host or external) are never rewritten.
    expect(
      rewriteShareAttachmentUrl(
        `http://localhost:3000/api/attachments/${ATTACHMENT_ID}`,
        'abcDEF1234567890'
      )
    ).toBe(`http://localhost:3000/api/attachments/${ATTACHMENT_ID}`);
    expect(
      rewriteShareAttachmentUrl(
        `https://evil.example/api/attachments/${ATTACHMENT_ID}`,
        'abcDEF1234567890'
      )
    ).toBe(`https://evil.example/api/attachments/${ATTACHMENT_ID}`);
    // Invalid tokens leave the URL untouched.
    expect(rewriteShareAttachmentUrl(`/api/attachments/${ATTACHMENT_ID}`, 'bad token')).toBe(
      `/api/attachments/${ATTACHMENT_ID}`
    );
    // Non-attachment URLs are left alone.
    expect(rewriteShareAttachmentUrl('https://example.com/a.png', 'abcDEF1234567890')).toBe(
      'https://example.com/a.png'
    );
  });
});
