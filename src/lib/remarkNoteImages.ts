import {
  imageHeightCss,
  imageWidthCss,
  parseImageHtmlElement,
  type NoteImageAttrs,
} from '@/lib/editor/imageAttrs';

/**
 * Remark plugin for read-only Markdown renderers (public share page, version
 * preview).
 *
 * The editor stores resized/aligned/linked images as safe HTML (`<img …>` or
 * `<a …><img …></a>`) so the extra presentation survives Markdown storage.
 * react-markdown escapes raw HTML by default, so this plugin rewrites those
 * exact image snippets into proper mdast image (and link) nodes with size and
 * alignment properties. Any other raw HTML is left untouched and stays escaped.
 */

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  alt?: string | null;
  title?: string | null;
  children?: MdNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, unknown>;
    hChildren?: MdNode[];
  };
}

const LINK_OPEN_RE = /^<a\b[^>]*>$/i;
const LINK_CLOSE_RE = /^<\/a>$/i;

function imageMdNode(attrs: NoteImageAttrs): MdNode | null {
  if (!attrs.src) return null;
  const hProperties: Record<string, unknown> = {};
  const widthCss = imageWidthCss(attrs.width);
  const heightCss = imageHeightCss(attrs.height);
  if (widthCss || heightCss) {
    hProperties.style = `${widthCss ? `width:${widthCss};` : ''}${heightCss ? `height:${heightCss};` : ''}`;
  }
  if (attrs.align) hProperties['data-align'] = attrs.align;
  const img: MdNode = {
    type: 'image',
    url: attrs.src,
    alt: attrs.alt,
    title: attrs.title,
    ...(Object.keys(hProperties).length > 0 ? { data: { hProperties } } : {}),
  };
  if (!attrs.link) return img;
  return {
    type: 'link',
    url: attrs.link,
    children: [img],
  };
}

function convertHtmlImage(raw: string): MdNode | null {
  const attrs = parseImageHtmlElement(raw);
  if (!attrs) return null;
  return imageMdNode(attrs);
}

export function remarkNoteImages() {
  return (tree: MdNode): void => {
    const visit = (node: MdNode): void => {
      if (!Array.isArray(node.children)) return;
      const blockLike = node.type === 'root' || node.type === 'blockquote' || node.type === 'listItem';
      const next: MdNode[] = [];
      const children = node.children;
      for (let i = 0; i < children.length; i += 1) {
        const child = children[i];
        if (child.type === 'html' && typeof child.value === 'string') {
          const raw = child.value.trim();
          // Split HTML anchor + image + closing anchor produced as three tokens.
          if (LINK_OPEN_RE.test(raw) && i + 2 < children.length) {
            const imgChild = children[i + 1];
            const closeChild = children[i + 2];
            const closeValue = closeChild?.type === 'html' ? closeChild.value : undefined;
            if (
              imgChild?.type === 'html' &&
              typeof imgChild.value === 'string' &&
              typeof closeValue === 'string' &&
              LINK_CLOSE_RE.test(closeValue.trim())
            ) {
              const combined = `${raw}${imgChild.value.trim()}${closeValue.trim()}`;
              const converted = convertHtmlImage(combined);
              if (converted) {
                next.push(blockLike ? { type: 'paragraph', children: [converted] } : converted);
                i += 2;
                continue;
              }
            }
          }
          // A self-contained `<img>` or `<a><img></a>` HTML token.
          if (/^(?:<a\b|<img\b)/i.test(raw)) {
            const converted = convertHtmlImage(raw);
            if (converted) {
              if (blockLike && node.type === 'root') {
                next.push({ type: 'paragraph', children: [converted] });
              } else if (blockLike) {
                next.push({ type: 'paragraph', children: [converted] });
              } else {
                next.push(converted);
              }
              continue;
            }
          }
          next.push(child);
          continue;
        }
        visit(child);
        next.push(child);
      }
      node.children = next;
    };
    visit(tree);
  };
}
