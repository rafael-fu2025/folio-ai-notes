import { Extension, mergeAttributes } from '@tiptap/core';
import Image from '@tiptap/extension-image';
import { NodeSelection } from '@tiptap/pm/state';
import { updateImageNode } from './imageEditing';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import {
  imageAttrsFromHtmlAttributes,
  imageAttrsFromNodeAttrs,
  imageHeightCss,
  imageWidthCss,
  isSafeImageSrc,
  normalizeImageAlign,
  normalizeImageHeight,
  normalizeImageLink,
  normalizeImageWidth,
  parseImageHtmlElement,
  serializeImageMarkdown,
  type NoteImageAttrs,
} from './imageAttrs';

export interface NoteImageOptions {
  inline: boolean;
  allowBase64: boolean;
  HTMLAttributes: Record<string, unknown>;
  resize: unknown;
  /** Called before a node-view interaction (drag-resize) mutates the document. */
  onBeforeImageEdit?: () => void;
}

const HTML_IMG_LINKED_RE = /^<a\b([^>]*)>\s*<img\b([^>]*?)\/?>\s*<\/a>/i;
const HTML_IMG_RE = /^<img\b([^>]*?)\/?>/i;
const HTML_IMG_BLOCK_LINKED_RE = /^<a\b([^>]*)>\s*<img\b([^>]*?)\/?>\s*<\/a>$/i;
const HTML_IMG_BLOCK_RE = /^<img\b([^>]*?)\/?>$/i;

function tokenToImageAttrs(token: Record<string, unknown>): NoteImageAttrs {
  const rawSrc =
    typeof token.href === 'string'
      ? token.href
      : typeof token.src === 'string'
      ? token.src
      : '';
  const link = typeof token.link === 'string' && token.link ? normalizeImageLink(token.link) : null;
  const alt =
    typeof token.text === 'string'
      ? token.text
      : typeof token.alt === 'string'
      ? token.alt
      : '';
  return {
    src: rawSrc,
    alt,
    title: typeof token.title === 'string' && token.title ? token.title : null,
    width: normalizeImageWidth(token.width),
    height: normalizeImageHeight(token.height),
    align: normalizeImageAlign(token.align),
    link,
  };
}

/**
 * Image node for the note editor.
 *
 * Extends TipTap's Image node with presentation attributes that survive a
 * Markdown round-trip (width, alignment, link) and a node view that provides
 * drag-to-resize handles, alignment, link wrapping and selection styling.
 */
export const NoteImage = Image.extend<NoteImageOptions>({
  addOptions() {
    return {
      ...(this.parent?.() ?? {}),
      inline: true,
      allowBase64: false,
      HTMLAttributes: {},
      resize: false,
      onBeforeImageEdit: undefined,
    } as NoteImageOptions;
  },

  addAttributes() {
    return {
      src: { default: null },
      alt: { default: '' },
      title: { default: null },
      width: { default: null },
      height: { default: null },
      align: { default: null },
      link: { default: null },
    };
  },

  parseHTML() {
    const allowBase64 = Boolean(this.options.allowBase64);
    return [
      {
        tag: allowBase64 ? 'img[src]' : 'img[src]:not([src^="data:"])',
        getAttrs: (element) => {
          const el = element as HTMLElement;
          const src = (el.getAttribute('src') || '').trim();
          if (!src) return false;
          if (!allowBase64 && /^data:/i.test(src)) return false;
          const style = el.getAttribute('style') || '';
          const styleWidth = /(?:^|;)\s*width\s*:\s*([^;]+)/i.exec(style)?.[1] ?? null;
          const anchor = el.closest('a[href]');
          const link = anchor ? normalizeImageLink(anchor.getAttribute('href') || '') : null;
          return {
            src,
            alt: el.getAttribute('alt') ?? '',
            title: el.getAttribute('title') || null,
            width: normalizeImageWidth(el.getAttribute('width') ?? styleWidth ?? el.style?.width),
            height: normalizeImageHeight(el.getAttribute('height') ?? el.style?.height),
            align: normalizeImageAlign(el.getAttribute('data-align')),
            link,
          };
        },
      },
    ];
  },

  renderHTML({ node }) {
    const attrs = imageAttrsFromNodeAttrs(node.attrs);
    const widthCss = imageWidthCss(attrs.width);
    const heightCss = imageHeightCss(attrs.height);
    const imgAttrs: Record<string, string> = {
      src: attrs.src,
      alt: attrs.alt,
      draggable: 'false',
    };
    if (attrs.title) imgAttrs.title = attrs.title;
    if (widthCss) imgAttrs.style = `width:${widthCss}`;
    if (heightCss) imgAttrs.style = `${imgAttrs.style ? `${imgAttrs.style};` : ''}height:${heightCss}`;
    if (attrs.align) imgAttrs['data-align'] = attrs.align;
    const imgTag = ['img', mergeAttributes(this.options.HTMLAttributes, imgAttrs)] as const;
    const linked = attrs.link
      ? ([
          'a',
          { href: attrs.link, target: '_blank', rel: 'noopener noreferrer nofollow' },
          imgTag,
        ] as const)
      : imgTag;
    if (attrs.align) {
      return ['span', { style: `display:block;text-align:${attrs.align}` }, linked] as const;
    }
    return linked;
  },

  parseMarkdown(token, helpers) {
    const attrs = tokenToImageAttrs(token as unknown as Record<string, unknown>);
    return helpers.createNode('image', { ...attrs });
  },

  renderMarkdown(node) {
    return serializeImageMarkdown(imageAttrsFromNodeAttrs(node.attrs));
  },

  markdownTokenizer: {
    name: 'noteImage',
    level: 'inline',
    start(src: string) {
      const match = /\[!\[|<img\b|<a\b[^>]*>\s*<img\b/i.exec(src);
      return match ? match.index : -1;
    },
    tokenize(src: string) {
      // Linked Markdown image: [![alt](src "title")](href)
      const linkedMd =
        /^\[!\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"([^"]*)")?\s*\)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"([^"]*)")?\s*\)/.exec(
          src
        );
      if (linkedMd) {
        return {
          type: 'image',
          raw: linkedMd[0],
          tokens: [],
          text: linkedMd[1],
          href: stripAngleBrackets(linkedMd[2]),
          title: linkedMd[3] ?? linkedMd[5] ?? null,
          link: stripAngleBrackets(linkedMd[4]),
        };
      }
      // <a href="..."><img ... /></a>
      const linkedHtml = HTML_IMG_LINKED_RE.exec(src);
      if (linkedHtml) {
        const attrs = imageAttrsFromHtmlAttributes(linkedHtml[2], linkedHtml[1]);
        if (attrs) {
          return {
            type: 'image',
            raw: linkedHtml[0],
            tokens: [],
            text: attrs.alt,
            href: attrs.src,
            title: attrs.title,
            width: attrs.width,
            height: attrs.height,
            align: attrs.align,
            link: attrs.link,
          };
        }
      }
      // <img ... />
      const html = HTML_IMG_RE.exec(src);
      if (html) {
        const attrs = imageAttrsFromHtmlAttributes(html[1], null);
        if (attrs) {
          return {
            type: 'image',
            raw: html[0],
            tokens: [],
            text: attrs.alt,
            href: attrs.src,
            title: attrs.title,
            width: attrs.width,
            height: attrs.height,
            align: attrs.align,
            link: attrs.link,
          };
        }
      }
      return undefined;
    },
  },

  addNodeView() {
    if (typeof document === 'undefined') return null;
    const onBeforeImageEdit = this.options.onBeforeImageEdit;

    return ({ node, editor, getPos }) => {
      let currentNode: ProseMirrorNode = node;

      const dom = document.createElement('span');
      dom.className = 'note-image-node';
      dom.dataset.noteImageNode = 'true';

      const frame = document.createElement('span');
      frame.className = 'note-image-frame';

      const anchor = document.createElement('a');
      anchor.className = 'note-image-anchor';
      anchor.draggable = false;

      const img = document.createElement('img');
      img.className = 'note-image-elm';
      img.draggable = false;
      img.decoding = 'async';
      img.alt = '';
      anchor.appendChild(img);
      frame.appendChild(anchor);

      const handle = document.createElement('span');
      handle.className = 'note-image-resize-handle';
      handle.dataset.resizeHandle = 'true';
      handle.setAttribute('aria-hidden', 'true');
      frame.appendChild(handle);
      dom.appendChild(frame);

      const applyAttrs = (target: ProseMirrorNode) => {
        const attrs = imageAttrsFromNodeAttrs(target.attrs);
        if (img.getAttribute('src') !== attrs.src) img.setAttribute('src', attrs.src);
        img.setAttribute('alt', attrs.alt);
        if (attrs.title) img.setAttribute('title', attrs.title);
        else img.removeAttribute('title');
        if (attrs.link) {
          anchor.setAttribute('href', attrs.link);
          anchor.setAttribute('target', '_blank');
          anchor.setAttribute('rel', 'noopener noreferrer nofollow');
          anchor.classList.add('has-link');
        } else {
          anchor.removeAttribute('href');
          anchor.removeAttribute('target');
          anchor.removeAttribute('rel');
          anchor.classList.remove('has-link');
        }
        const widthCss = imageWidthCss(attrs.width);
        const heightCss = imageHeightCss(attrs.height);
        if (attrs.align) dom.dataset.align = attrs.align;
        else delete dom.dataset.align;
        if (attrs.width) dom.dataset.width = attrs.width;
        else delete dom.dataset.width;
        if (attrs.height) dom.dataset.height = attrs.height;
        else delete dom.dataset.height;
        frame.style.display = attrs.align ? 'block' : 'inline-block';
        frame.style.width = widthCss ?? '';
        frame.style.maxWidth = '100%';
        frame.style.marginLeft = attrs.align === 'center' || attrs.align === 'right' ? 'auto' : '0';
        frame.style.marginRight = attrs.align === 'center' ? 'auto' : '0';
        frame.style.textAlign = attrs.align && !widthCss ? attrs.align : '';
        if (widthCss) {
          img.style.width = '100%';
          img.style.height = heightCss ?? 'auto';
          img.style.maxHeight = 'none';
        } else if (heightCss) {
          img.style.width = 'auto';
          img.style.height = heightCss;
          img.style.maxHeight = 'none';
        } else {
          img.style.width = '';
          img.style.height = '';
          img.style.maxHeight = '';
        }
      };
      applyAttrs(node);

      // A plain click selects the image (toolbar + context actions) instead of
      // moving the caret; Ctrl/Cmd+click on a linked image opens the link.
      frame.addEventListener('click', (event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest('[data-resize-handle]')) return;
        if (event.metaKey || event.ctrlKey) return;
        const pos = getPos();
        if (typeof pos !== 'number') return;
        const sel = editor.state.selection;
        if (sel instanceof NodeSelection && sel.from === pos) return;
        event.preventDefault();
        editor.commands.setNodeSelection(pos);
      });

      // Non-modifier click on a linked image selects it instead of navigating.
      anchor.addEventListener('click', (event) => {
        const href = anchor.getAttribute('href');
        if (!href) return;
        if (event.metaKey || event.ctrlKey) return;
        event.preventDefault();
        const pos = getPos();
        if (typeof pos === 'number') editor.commands.setNodeSelection(pos);
      });

      // Drag-to-resize from the bottom-right handle.
      let dragCleanup: (() => void) | null = null;
      const stopDragListeners = () => {
        if (dragCleanup) {
          dragCleanup();
          dragCleanup = null;
        }
      };
      const onPointerDown = (event: PointerEvent) => {
        if (event.button !== undefined && event.button !== 0) return;
        const pos = getPos();
        if (typeof pos !== 'number') return;
        event.preventDefault();
        event.stopPropagation();
        stopDragListeners();
        editor.commands.setNodeSelection(pos);
        const rect = img.getBoundingClientRect();
        const startX = event.clientX;
        const startWidth = rect.width || img.offsetWidth || 200;
        const container = frame.parentElement;
        const maxWidth = Math.max(120, container?.clientWidth || 1200);
        let nextWidth = startWidth;
        let moved = false;
          dom.classList.add('is-resizing');
          if (dom.dataset.align) {
            frame.style.marginLeft = dom.dataset.align === 'center' || dom.dataset.align === 'right' ? 'auto' : '0';
            frame.style.marginRight = dom.dataset.align === 'center' ? 'auto' : '0';
            frame.style.display = 'block';
            frame.style.textAlign = '';
          }

        const onMove = (moveEvent: PointerEvent) => {
          const dx = moveEvent.clientX - startX;
          if (Math.abs(dx) > 1) moved = true;
          nextWidth = Math.min(maxWidth, Math.max(48, Math.round(startWidth + dx)));
          frame.style.width = `${nextWidth}px`;
          frame.style.marginLeft = dom.dataset.align === 'center' || dom.dataset.align === 'right' ? 'auto' : '0';
          frame.style.marginRight = dom.dataset.align === 'center' ? 'auto' : '0';
          frame.style.display = dom.dataset.align ? 'block' : 'inline-block';
          frame.style.textAlign = '';
          img.style.width = '100%';
          img.style.height = 'auto';
          img.style.maxHeight = 'none';
          dom.dataset.width = String(nextWidth);
        };
        const finish = () => {
          dom.classList.remove('is-resizing');
          stopDragListeners();
          const latestPos = getPos();
          if (typeof latestPos !== 'number' || !editor.state.doc.nodeAt(latestPos)) {
            return;
          }
          if (!moved || Math.round(nextWidth) === Math.round(startWidth)) {
            applyAttrs(currentNode);
            return;
          }
          onBeforeImageEdit?.();
          const latest = editor.state.doc.nodeAt(latestPos);
          if (!latest || latest.type.name !== 'image') return;
          updateImageNode(editor, latestPos, {
            width: String(Math.round(nextWidth)),
            height: null,
          });
        };
        const onUp = () => finish();
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
        document.addEventListener('pointercancel', onUp);
        dragCleanup = () => {
          document.removeEventListener('pointermove', onMove);
          document.removeEventListener('pointerup', onUp);
          document.removeEventListener('pointercancel', onUp);
        };
      };
      handle.addEventListener('pointerdown', onPointerDown);

      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type !== currentNode.type) return false;
          currentNode = updatedNode;
          applyAttrs(updatedNode);
          return true;
        },
        selectNode() {
          dom.classList.add('is-selected', 'ProseMirror-selectednode');
        },
        deselectNode() {
          dom.classList.remove('is-selected', 'ProseMirror-selectednode');
        },
        stopEvent(event: Event) {
          const target = event.target as Node | null;
          return Boolean(target && handle.contains(target));
        },
        ignoreMutation() {
          return true;
        },
        destroy() {
          stopDragListeners();
          handle.removeEventListener('pointerdown', onPointerDown);
        },
      };
    };
  },
});

function stripAngleBrackets(value: string): string {
  const raw = value.trim();
  if (raw.startsWith('<') && raw.endsWith('>')) return raw.slice(1, -1);
  return raw;
}

/**
 * Block-level tokenizer for standalone HTML image lines (`<img …>` or
 * `<a …><img …></a>` on their own line). Marked would otherwise emit a generic
 * HTML block that react-markdown shows as escaped text.
 */
export const NoteImageBlockMarkdown = Extension.create({
  name: 'noteImageBlockMarkdown',
  markdownTokenName: 'noteImageBlock',

  markdownTokenizer: {
    name: 'noteImageBlock',
    level: 'block',
    start(src: string) {
      const match = /(?:^|\n)[ \t]{0,3}(?:<img\b|<a\b[^>]*>\s*<img\b)/i.exec(src);
      if (!match) return -1;
      return match.index + (match[0].startsWith('\n') ? 1 : 0);
    },
    tokenize(src: string) {
      const match = /^[ \t]{0,3}(<a\b[^>]*>\s*<img\b[^>]*?\/?>\s*<\/a>|<img\b[^>]*?\/?>)[ \t]*(?:\r?\n|$)/i.exec(
        src
      );
      if (!match) return undefined;
      const element = match[1];
      const parsed = parseImageHtmlElement(element);
      if (!parsed) return undefined;
      // Only treat it as a block when the matched tag is the whole line.
      const linked = HTML_IMG_BLOCK_LINKED_RE.exec(element);
      const single = HTML_IMG_BLOCK_RE.exec(element);
      if (!linked && !single) return undefined;
      return {
        type: 'noteImageBlock',
        raw: match[0],
        tokens: [],
        src: parsed.src,
        alt: parsed.alt,
        title: parsed.title,
        width: parsed.width,
        height: parsed.height,
        align: parsed.align,
        link: parsed.link,
      };
    },
  },

  parseMarkdown(token, helpers) {
    const attrs = tokenToImageAttrs(token as unknown as Record<string, unknown>);
    const image = helpers.createNode('image', { ...attrs });
    return helpers.createNode('paragraph', undefined, [image]);
  },
});

/** Validate and build image attrs from raw user input (toolbar/modal). */
export function buildNoteImageAttrs(input: Partial<NoteImageAttrs> & { src: string }): NoteImageAttrs {
  return {
    src: input.src,
    alt: input.alt ?? '',
    title: input.title ? input.title : null,
    width: normalizeImageWidth(input.width),
    height: normalizeImageHeight(input.height),
    align: normalizeImageAlign(input.align),
    link: input.link ? normalizeImageLink(input.link) : null,
  };
}

export function isSafeNoteImageAttrs(attrs: NoteImageAttrs): boolean {
  return isSafeImageSrc(attrs.src);
}
