import * as cheerio from 'cheerio';

/**
 * Turn a raw HTML document into readable Markdown-ish text. Shared by the web
 * clipper and the assistant's `fetch_web_page` tool. Everything here treats
 * the HTML as untrusted data: scripts/styles/forms are dropped and the output
 * is plain text.
 */

export interface DomNode {
  type?: string;
  name?: string;
  data?: string;
  attribs?: Record<string, string>;
  children?: DomNode[];
}

export const SKIP_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'svg',
  'nav',
  'footer',
  'aside',
  'header',
  'iframe',
  'form',
  'button',
  'template',
  'canvas',
  'object',
  'embed',
  'select',
  'textarea',
  'input',
]);

export const BLOCK_TAGS = new Set([
  'p',
  'div',
  'section',
  'article',
  'main',
  'figure',
  'figcaption',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'ul',
  'ol',
  'dl',
  'dt',
  'dd',
  'details',
  'summary',
]);

export function collectRawText(node: DomNode): string {
  if (node.type === 'text') return node.data || '';
  if (!node.children) return '';
  return node.children.map(collectRawText).join('');
}

export function serializeNode(node: DomNode, baseUrl: string): string {
  if (node.type === 'text') {
    return (node.data || '').replace(/\s+/g, ' ');
  }
  if (node.type === 'comment' || node.type === 'directive' || node.type === 'cdata') {
    return '';
  }

  const tag = (node.name || '').toLowerCase();
  const children = node.children || [];

  if (tag && SKIP_TAGS.has(tag)) return '';
  if (tag === 'br') return '\n';
  if (tag === 'hr') return '\n\n---\n\n';

  if (tag === 'pre') {
    const raw = collectRawText(node).replace(/\r\n?/g, '\n').trim();
    return `\n\n\`\`\`\n${raw}\n\`\`\`\n\n`;
  }

  if (tag === 'a') {
    const href = node.attribs?.href;
    const text = children
      .map((c) => serializeNode(c, baseUrl))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!href) return text;
    let absolute: string | null = null;
    try {
      const resolved = new URL(href, baseUrl);
      if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
        absolute = resolved.toString();
      }
    } catch {
      absolute = null;
    }
    if (!absolute) return text;
    if (!text) return absolute;
    return `[${text}](${absolute})`;
  }

  if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
    const level = Number(tag[1]);
    const text = children
      .map((c) => serializeNode(c, baseUrl))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return '';
    return `\n\n${'#'.repeat(level)} ${text}\n\n`;
  }

  if (tag === 'h4' || tag === 'h5' || tag === 'h6') {
    const text = children
      .map((c) => serializeNode(c, baseUrl))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return '';
    return `\n\n${text}\n\n`;
  }

  if (tag === 'li') {
    const text = children
      .map((c) => serializeNode(c, baseUrl))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return '';
    return `\n- ${text}\n`;
  }

  if (tag === 'blockquote') {
    const text = children
      .map((c) => serializeNode(c, baseUrl))
      .join('')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!text) return '';
    return `\n\n${text
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')}\n\n`;
  }

  if (tag === 'td' || tag === 'th') {
    const text = children
      .map((c) => serializeNode(c, baseUrl))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    return text ? `${text} | ` : '';
  }

  if (tag === 'img') return '';

  const inner = children.map((c) => serializeNode(c, baseUrl)).join('');
  if (tag && BLOCK_TAGS.has(tag)) {
    return `\n\n${inner}\n\n`;
  }
  return inner;
}

export interface ExtractedPage {
  title: string;
  /** Readable body text (Markdown-ish), trimmed to maxChars. */
  markdown: string;
  /** True when the body was cut at maxChars. */
  truncated: boolean;
}

export function extractReadablePage(
  html: string,
  sourceUrl: string,
  opts: { maxChars?: number } = {}
): ExtractedPage {
  const maxChars = opts.maxChars ?? 20_000;
  const $ = cheerio.load(html);

  const ogTitle =
    $('meta[property="og:title"]').attr('content') ||
    $('meta[name="og:title"]').attr('content');
  const rawTitle = ((ogTitle || $('title').first().text()) || '').replace(/\s+/g, ' ').trim();
  const title = (rawTitle || sourceUrl).slice(0, 140);

  const article = $('article').first();
  const main = $('main').first();
  const body = $('body').first();

  let rootNode: DomNode | undefined;
  if (article.length) {
    rootNode = article.get(0) as unknown as DomNode;
  } else if (main.length) {
    rootNode = main.get(0) as unknown as DomNode;
  } else if (body.length) {
    rootNode = body.get(0) as unknown as DomNode;
  } else {
    rootNode = $.root().get(0) as unknown as DomNode;
  }

  let markdown = rootNode ? serializeNode(rootNode, sourceUrl) : '';
  markdown = markdown
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const truncated = markdown.length > maxChars;
  if (truncated) markdown = markdown.slice(0, maxChars).trim();

  return { title, markdown, truncated };
}
