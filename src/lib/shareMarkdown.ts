/**
 * Remark plugins for rendering shared notes (public /share/[token] page).
 *
 * Shared notes are rendered with react-markdown + remark-gfm, which handles
 * standard Markdown (bold, links, tables, code, task lists…). These plugins
 * add the app-specific pieces:
 * - single newlines are visible line breaks (matches the note editor)
 * - `[[Note Title]]` wiki-links render as styled, non-clickable tokens
 * - attachment URLs (`/api/attachments/<uuid>`) are rewritten to the public
 *   share-scoped route so images/files load for viewers without a session
 */

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, unknown>;
    hChildren?: MdNode[];
  };
}

/** Treat a single newline inside a paragraph as a line break (`<br>`). */
export function remarkLineBreaks() {
  return (tree: MdNode): void => {
    const visit = (node: MdNode): void => {
      if (!node.children) return;
      const next: MdNode[] = [];
      for (const child of node.children) {
        if (
          child.type === 'text' &&
          typeof child.value === 'string' &&
          child.value.includes('\n')
        ) {
          const lines = child.value.split('\n');
          lines.forEach((line, index) => {
            if (index > 0) next.push({ type: 'break' });
            if (line) next.push({ type: 'text', value: line });
          });
        } else {
          visit(child);
          next.push(child);
        }
      }
      node.children = next;
    };
    visit(tree);
  };
}

/** Render `[[Note Title]]` as a styled span (viewers have no access to notes). */
export function remarkWikiLinks() {
  return (tree: MdNode): void => {
    const visit = (node: MdNode): void => {
      if (!node.children) return;
      const next: MdNode[] = [];
      for (const child of node.children) {
        if (
          child.type === 'text' &&
          typeof child.value === 'string' &&
          child.value.includes('[[')
        ) {
          const parts = child.value.split(/(\[\[[^\[\]\n]+\]\])/g);
          for (const part of parts) {
            const match = /^\[\[([^\[\]\n]+)\]\]$/.exec(part);
            if (match) {
              const title = match[1].trim();
              next.push({
                type: 'wikiLink',
                value: title,
                data: {
                  hName: 'span',
                  hProperties: { className: ['wiki-link'] },
                  hChildren: [{ type: 'text', value: title }],
                },
              });
            } else if (part) {
              next.push({ type: 'text', value: part });
            }
          }
        } else {
          visit(child);
          next.push(child);
        }
      }
      node.children = next;
    };
    visit(tree);
  };
}

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;
// Only same-app relative attachment URLs (the form the editor stores) are
// rewritten; external hosts are never touched.
const ATTACHMENT_URL_RE =
  /^\/api\/attachments\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?=$|[?#])/;

/**
 * Rewrite attachment URLs in image/link nodes to the public share-scoped
 * route. Returns the rewritten URL, or the original when it is not an
 * attachment reference.
 */
export function rewriteShareAttachmentUrl(url: string, shareToken: string): string {
  if (!SHARE_TOKEN_RE.test(shareToken)) return url;
  const match = ATTACHMENT_URL_RE.exec(url);
  if (!match) return url;
  const suffix = url.slice(match[0].length);
  return `/api/share/${encodeURIComponent(shareToken)}/attachments/${match[1].toLowerCase()}${suffix}`;
}

/** Rewrite attachment links/images to the share-scoped public route. */
export function remarkShareAttachments(options: { shareToken: string }) {
  const shareToken = options?.shareToken || '';
  return (tree: MdNode): void => {
    const visit = (node: MdNode): void => {
      if (
        (node.type === 'image' || node.type === 'link') &&
        typeof node.url === 'string'
      ) {
        node.url = rewriteShareAttachmentUrl(node.url, shareToken);
      }
      if (node.children) node.children.forEach(visit);
    };
    visit(tree);
  };
}
