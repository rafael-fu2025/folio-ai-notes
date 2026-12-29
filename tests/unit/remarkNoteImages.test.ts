import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { remarkNoteImages } from '@/lib/remarkNoteImages';

function render(markdown: string): string {
  return renderToStaticMarkup(
    React.createElement(
      Markdown,
      { remarkPlugins: [remarkGfm, remarkNoteImages] },
      markdown
    )
  );
}

const ATTACHMENT_ID = '123e4567-e89b-12d3-a456-426614174000';

describe('remarkNoteImages', () => {
  it('renders a resized/aligned HTML image with its presentation attributes', () => {
    const html = render(
      `<img src="/api/attachments/${ATTACHMENT_ID}" alt="diagram" width="50%" data-align="center" />`
    );
    expect(html).toContain(`src="/api/attachments/${ATTACHMENT_ID}"`);
    expect(html).toContain('alt="diagram"');
    expect(html).toContain('style="width:50%"');
    expect(html).toContain('data-align="center"');
    expect(html).not.toContain('&lt;img');
  });

  it('renders a linked, resized image as an anchor wrapping the image', () => {
    const html = render(
      '<a href="https://example.com/page"><img src="https://example.com/a.png" alt="pic" width="320" data-align="right" /></a>'
    );
    expect(html).toContain('<a href="https://example.com/page">');
    expect(html).toContain('src="https://example.com/a.png"');
    expect(html).toContain('style="width:320px"');
    expect(html).toContain('data-align="right"');
  });

  it('renders an inline linked HTML image inside a paragraph', () => {
    const html = render(
      'Before <a href="https://example.com"><img src="https://example.com/a.png" alt="pic" width="320" /></a> after'
    );
    expect(html).toContain('Before <a href="https://example.com"><img');
    expect(html).toContain(' after</p>');
  });

  it('keeps plain Markdown images unchanged', () => {
    const html = render('![alt](https://example.com/a.png "Cap")');
    expect(html).toContain('<p><img src="https://example.com/a.png" alt="alt" title="Cap"/></p>');
  });

  it('leaves unsafe raw HTML escaped', () => {
    const html = render('<img src="javascript:alert(1)" alt="bad" />\n\n<script>alert(1)</script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;');
  });
});
