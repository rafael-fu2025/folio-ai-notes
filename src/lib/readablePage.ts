import {
  parse as parseHtml,
  NodeType,
  type HTMLElement,
  type Node as HtmlNode,
} from 'node-html-parser';

/**
 * Turn a raw HTML document into readable Markdown-ish text. Shared by the web
 * clipper and the assistant's `fetch_web_page` tool. Everything here treats
 * the HTML as untrusted data: scripts/styles/forms are dropped, recursion depth
 * is capped against deeply nested HTML DoS (F-07), and the output is plain text.
 */

const MAX_DOM_DEPTH = 128;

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

function toDomNode(node: HtmlNode, depth = 0): DomNode | null {
  if (depth > MAX_DOM_DEPTH) return null;
  if (node.nodeType === NodeType.TEXT_NODE) {
    return { type: 'text', data: node.text };
  }
  if (node.nodeType === NodeType.COMMENT_NODE) {
    return { type: 'comment' };
  }
  if (node.nodeType === NodeType.ELEMENT_NODE) {
    const el = node as HTMLElement;
    const tag = (el.rawTagName || '').toLowerCase();
    if (tag && SKIP_TAGS.has(tag)) {
      return { type: 'tag', name: tag, children: [] };
    }
    const children: DomNode[] = [];
    for (const child of el.childNodes) {
      const converted = toDomNode(child, depth + 1);
      if (converted) children.push(converted);
    }
    return {
      type: 'tag',
      name: tag,
      attribs: el.attributes,
      children,
    };
  }
  return null;
}

export function collectRawText(node: DomNode, depth = 0): string {
  if (depth > MAX_DOM_DEPTH) return '';
  if (node.type === 'text') return node.data || '';
  if (!node.children) return '';
  return node.children.map((c) => collectRawText(c, depth + 1)).join('');
}

export function serializeNode(node: DomNode, baseUrl: string, depth = 0): string {
  if (depth > MAX_DOM_DEPTH) return '';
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
    const raw = collectRawText(node, depth + 1).replace(/\r\n?/g, '\n').trim();
    return `\n\n\`\`\`\n${raw}\n\`\`\`\n\n`;
  }

  if (tag === 'a') {
    const href = node.attribs?.href;
    const text = children
      .map((c) => serializeNode(c, baseUrl, depth + 1))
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
      .map((c) => serializeNode(c, baseUrl, depth + 1))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return '';
    return `\n\n${'#'.repeat(level)} ${text}\n\n`;
  }

  if (tag === 'h4' || tag === 'h5' || tag === 'h6') {
    const text = children
      .map((c) => serializeNode(c, baseUrl, depth + 1))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return '';
    return `\n\n${text}\n\n`;
  }

  if (tag === 'li') {
    const text = children
      .map((c) => serializeNode(c, baseUrl, depth + 1))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return '';
    return `\n- ${text}\n`;
  }

  if (tag === 'blockquote') {
    const text = children
      .map((c) => serializeNode(c, baseUrl, depth + 1))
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
      .map((c) => serializeNode(c, baseUrl, depth + 1))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    return text ? `${text} | ` : '';
  }

  if (tag === 'img') return '';

  const inner = children.map((c) => serializeNode(c, baseUrl, depth + 1)).join('');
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
  const root = parseHtml(html, {
    blockTextElements: {
      script: false,
      noscript: false,
      style: false,
      pre: true,
    },
  });

  const ogTitle =
    root.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
    root.querySelector('meta[name="og:title"]')?.getAttribute('content');
  const rawTitle = ((ogTitle || root.querySelector('title')?.text) || '')
    .replace(/\s+/g, ' ')
    .trim();
  const title = (rawTitle || sourceUrl).slice(0, 140);

  const selected =
    root.querySelector('article') ||
    root.querySelector('main') ||
    root.querySelector('body') ||
    root;

  const rootNode = toDomNode(selected);
  let markdown = rootNode ? serializeNode(rootNode, sourceUrl) : '';
  markdown = markdown
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const truncated = markdown.length > maxChars;
  if (truncated) markdown = markdown.slice(0, maxChars).trim();

  return { title, markdown, truncated };
}
