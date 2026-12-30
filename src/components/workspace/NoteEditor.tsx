'use client';

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { JSONContent } from '@tiptap/core';
import type { EditorProps } from '@tiptap/pm/view';
import type { FormatAction } from '@/components/workspace/EditorToolbar';
import { buildNoteEditorExtensions } from '@/lib/editor/extensions';
import { parseMarkdownToDoc } from '@/lib/editor/markdownDoc';
import {
  deleteImageNode,
  findImageAtDomNode,
  getSelectedImageNode,
  selectImageNode,
  updateImageNode,
  type ImageAttrPatch,
  type SelectedImage,
} from '@/lib/editor/imageEditing';
import {
  imageAttrsFromNodeAttrs,
  isSafeImageSrc,
  serializeImageMarkdown,
} from '@/lib/editor/imageAttrs';
import { FloatingImageToolbar } from '@/components/workspace/FloatingImageToolbar';
import { ImageSettingsModal, type ImageSettingsFocus } from '@/components/workspace/ImageSettingsModal';

export interface NoteEditorContextMenuPayload {
  from: number;
  to: number;
  text: string;
  hasSelection: boolean;
  clientX: number;
  clientY: number;
  /** Image node under the pointer / selected when the menu was opened. */
  image: { pos: number; attrs: SelectedImage['attrs'] } | null;
}

/** Imperative image operations exposed to the workspace menu/modals. */
export interface NoteEditorImageActions {
  selectImage: (pos: number) => boolean;
  getSelectedImage: () => SelectedImage | null;
  updateImage: (pos: number, patch: ImageAttrPatch) => boolean;
  deleteImage: (pos: number) => boolean;
  requestReplaceImage: (pos: number) => void;
  requestImageSettings: (mode: 'full' | 'link', focus?: ImageSettingsFocus, pos?: number) => void;
  replaceImageAt: (pos: number, markdown: string) => boolean;
}

export interface NoteEditorNoteOption {
  id: string;
  title: string;
  folder: string;
}

export interface NoteEditorHandle {
  format: (action: FormatAction) => void;
  focus: () => void;
  focusEnd: () => void;
  scrollToBottom: () => void;
  getMarkdown: () => string;
  getSelectedText: () => string;
  getCurrentLineText: () => string;
  getSelectionRange: () => { from: number; to: number };
  restoreSelection: (from: number, to: number) => void;
  insertMarkdown: (markdown: string) => void;
  replaceSelectionWithMarkdown: (
    markdown: string,
    range?: { from: number; to: number }
  ) => void;
  startWikiLink: () => void;
  imageActions: NoteEditorImageActions;
}

interface NoteEditorProps {
  /** Stored Markdown for the note (only read on mount / external updates). */
  content: string;
  /** Notes offered by the `[[` wiki-link autocomplete (excludes this note). */
  notes: NoteEditorNoteOption[];
  onChange: (markdown: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  /** Called before a programmatic edit so the workspace can push an undo checkpoint. */
  onBeforeEdit: () => void;
  onUploadFile: (file: File) => void;
  onContextMenu: (payload: NoteEditorContextMenuPayload) => void;
  onOpenWikiLink: (title: string) => void;
  /** Optional toast/notice callback for image actions. */
  onNotify?: (message: string) => void;
  /** The workspace owns the file picker for replacing an image. */
  onRequestReplaceImage?: (pos: number) => void;
  /** The workspace owns the settings modal (so it can live at the app root). */
  onRequestImageSettings?: (mode: 'full' | 'link', focus?: ImageSettingsFocus, pos?: number) => void;
  /**
   * Mobile-only content rendered at the top of the editor's own scroll area so
   * the note title/meta/tags scroll away with the note instead of staying
   * pinned above it. `null` on desktop, where the workspace renders them above.
   */
  scrollHeader?: ReactNode;
}

type SlashCommandId =
  | 'h2'
  | 'task'
  | 'bullet'
  | 'quote'
  | 'codeblock'
  | 'table'
  | 'callout'
  | 'divider'
  | 'wikilink'
  | 'date';

interface SlashCommand {
  id: SlashCommandId;
  label: string;
  hint: string;
}

const SLASH_COMMANDS: SlashCommand[] = [
  { id: 'h2', label: 'Heading 2', hint: 'Section heading' },
  { id: 'task', label: 'Task Item', hint: 'Tracked checkbox' },
  { id: 'bullet', label: 'Bullet List', hint: 'Unordered item' },
  { id: 'quote', label: 'Quote', hint: 'Blockquote callout' },
  { id: 'codeblock', label: 'Code Block', hint: 'Fenced snippet' },
  { id: 'table', label: 'Table', hint: '3×3 table' },
  { id: 'callout', label: 'Callout', hint: 'Highlighted note' },
  { id: 'divider', label: 'Divider', hint: 'Horizontal rule' },
  { id: 'wikilink', label: 'Wiki-Link', hint: 'Link another note' },
  { id: 'date', label: 'Today Date', hint: 'ISO date stamp' },
];

interface MenuState {
  query: string;
  index: number;
  /** Absolute document position where the trigger starts (`/` or `[[`). */
  from: number;
}

/** Text of a leaf node as it appears in Markdown. */
function leafText(node: ProseMirrorNode): string {
  if (node.type.name === 'wikiLink') {
    return `[[${(node.attrs.title as string) || ''}]]`;
  }
  if (node.type.name === 'hardBreak') return '\n';
  if (node.type.name === 'image') {
    return serializeImageMarkdown(imageAttrsFromNodeAttrs(node.attrs));
  }
  return '';
}

function textBetween(doc: ProseMirrorNode, from: number, to: number): string {
  return doc.textBetween(from, to, '\n', leafText);
}

function wikiSuggestionsFor(query: string, notes: NoteEditorNoteOption[]): NoteEditorNoteOption[] {
  const q = query.trim().toLowerCase();
  return notes
    .filter((n) => n.title.trim())
    .filter((n) => (!q ? true : n.title.toLowerCase().includes(q)))
    .slice(0, 7);
}

const WORD_CHAR = /[A-Za-z0-9_'-]/;

/** Expand a collapsed cursor to the word under it (for right-click formatting). */
function wordRangeAt(doc: ProseMirrorNode, pos: number): { from: number; to: number } {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return { from: pos, to: pos };
  const start = $pos.start();
  // One placeholder character per leaf keeps offsets aligned with document positions.
  const full = doc.textBetween(start, $pos.end(), '\uFFFC', '\uFFFC');
  const offset = Math.max(0, Math.min(pos - start, full.length));
  if (!full) return { from: pos, to: pos };
  let a = offset;
  let b = offset;
  while (a > 0 && WORD_CHAR.test(full[a - 1])) a -= 1;
  while (b < full.length && WORD_CHAR.test(full[b])) b += 1;
  if (a === b) return { from: pos, to: pos };
  return { from: start + a, to: start + b };
}

/** First image node's attrs inside a parsed markdown JSON document, if any. */
function findFirstImageAttrs(docJson: JSONContent): SelectedImage['attrs'] | null {
  const stack: JSONContent[] = [...(docJson.content ?? [])];
  while (stack.length > 0) {
    const node = stack.shift() as JSONContent;
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'image') {
      return imageAttrsFromNodeAttrs(node.attrs as Record<string, unknown>);
    }
    if (Array.isArray(node.content)) stack.push(...node.content);
  }
  return null;
}

export const NoteEditor = forwardRef<NoteEditorHandle, NoteEditorProps>(function NoteEditor(
  props,
  ref
) {
  const propsRef = useRef(props);
  propsRef.current = props;

  const [initialDoc] = useState(() => parseMarkdownToDoc(props.content));
  const editorRef = useRef<Editor | null>(null);
  const lastEmittedRef = useRef(props.content);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [slash, setSlash] = useState<MenuState | null>(null);
  const [wiki, setWiki] = useState<MenuState | null>(null);
  const slashRef = useRef(slash);
  slashRef.current = slash;
  const wikiRef = useRef(wiki);
  wikiRef.current = wiki;
  const suppressedRef = useRef(false);

  const wikiSuggestions = useMemo(
    () => (wiki ? wikiSuggestionsFor(wiki.query, props.notes) : []),
    [wiki, props.notes]
  );

  // Extensions are per-editor so the image node view can push undo checkpoints
  // through the current workspace props.
  const extensions = useMemo(
    () =>
      buildNoteEditorExtensions({
        onBeforeImageEdit: () => propsRef.current.onBeforeEdit(),
      }),
    []
  );

  const [imageModal, setImageModal] = useState<{
    pos: number;
    mode: 'full' | 'link';
    focus?: ImageSettingsFocus;
    attrs: SelectedImage['attrs'];
  } | null>(null);

  const refreshMenus = () => {
    const ed = editorRef.current;
    if (!ed || !ed.view) return;
    const { state } = ed;
    const sel = state.selection;
    if (!sel.empty) {
      suppressedRef.current = false;
      setSlash(null);
      setWiki(null);
      return;
    }
    const $from = sel.$from;
    const parent = $from.parent;
    if (parent.type.name !== 'paragraph') {
      suppressedRef.current = false;
      setSlash(null);
      setWiki(null);
      return;
    }
    const textBefore = parent.textBetween(0, $from.parentOffset, undefined, '\uFFFC');
    const slashMatch = /(?:^|\n)\/(\S*)$/.exec(textBefore);
    const codeActive = $from.marks().some((m) => m.type.name === 'code');
    const wikiMatch = codeActive ? null : /\[\[([^\[\]\n]*)$/.exec(textBefore);
    if (suppressedRef.current) {
      if (!slashMatch && !wikiMatch) suppressedRef.current = false;
      return;
    }
    if (slashMatch) {
      const from =
        $from.start() + slashMatch.index + (slashMatch[0].startsWith('\n') ? 1 : 0);
      setSlash((prev) =>
        prev && prev.from === from && prev.query === slashMatch[1]
          ? prev
          : { query: slashMatch[1], index: 0, from }
      );
      setWiki(null);
    } else if (wikiMatch) {
      const from = $from.start() + wikiMatch.index;
      setWiki((prev) =>
        prev && prev.from === from && prev.query === wikiMatch[1]
          ? prev
          : { query: wikiMatch[1], index: 0, from }
      );
      setSlash(null);
    } else {
      setSlash(null);
      setWiki(null);
    }
  };

  const replaceWikiRange = (from: number, to: number, title: string) => {
    const ed = editorRef.current;
    if (!ed || !ed.view) return;
    const nodeType = ed.schema.nodes.wikiLink;
    if (!nodeType) return;
    const node = nodeType.create({ title });
    const tr = ed.state.tr.replaceWith(from, to, node);
    const after = Math.max(0, Math.min(from + 1, tr.doc.content.size));
    try {
      tr.setSelection(TextSelection.near(tr.doc.resolve(after)));
    } catch {
      // Keep the default selection if it cannot be placed after the node.
    }
    ed.view.dispatch(tr);
    ed.commands.focus();
  };

  const applyWikiTitle = (title: string) => {
    const ed = editorRef.current;
    const w = wikiRef.current;
    if (!ed || !w) return;
    const to = ed.state.selection.from;
    const from = Math.min(w.from, to);
    propsRef.current.onBeforeEdit();
    setWiki(null);
    replaceWikiRange(from, to, title);
  };

  const applySlashItem = (item: SlashCommand) => {
    const ed = editorRef.current;
    const state = slashRef.current;
    if (!ed) return;
    const sel = ed.state.selection;
    const from = state ? Math.min(state.from, sel.from) : sel.$from.start();
    const to = sel.from;
    propsRef.current.onBeforeEdit();
    setSlash(null);
    const chain = ed.chain().focus().deleteRange({ from, to });
    switch (item.id) {
      case 'h2':
        chain.setHeading({ level: 2 }).run();
        break;
      case 'task':
        chain.toggleTaskList().run();
        break;
      case 'bullet':
        chain.toggleBulletList().run();
        break;
      case 'quote':
        chain.toggleBlockquote().run();
        break;
      case 'codeblock':
        chain.toggleCodeBlock().run();
        break;
      case 'table':
        chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
        break;
      case 'callout':
        chain
          .toggleBlockquote()
          .insertContent({
            type: 'text',
            text: 'Note: ',
            marks: [{ type: 'bold' }],
          })
          .run();
        break;
      case 'divider':
        chain.setHorizontalRule().run();
        break;
      case 'wikilink':
        chain.insertContent('[[').run();
        refreshMenus();
        break;
      case 'date':
        chain.insertContent(new Date().toISOString().slice(0, 10)).run();
        break;
    }
  };

  const editorPropsRef = useRef<EditorProps>({
    attributes: {
      class: 'markdown-body note-editor focus:outline-none',
      'aria-multiline': 'true',
      'aria-label': 'Note content',
    },
    handleKeyDown(_view, event) {
      const ed = editorRef.current;
      if (!ed) return false;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && key === 'z' && !event.shiftKey) {
        event.preventDefault();
        propsRef.current.onUndo();
        return true;
      }
      if ((mod && key === 'z' && event.shiftKey) || (mod && key === 'y')) {
        event.preventDefault();
        propsRef.current.onRedo();
        return true;
      }
      const wikiState = wikiRef.current;
      if (wikiState) {
        const suggestions = wikiSuggestionsFor(wikiState.query, propsRef.current.notes);
        if (event.key === 'ArrowDown' && suggestions.length > 0) {
          event.preventDefault();
          setWiki((s) =>
            s ? { ...s, index: (s.index + 1) % suggestions.length } : s
          );
          return true;
        }
        if (event.key === 'ArrowUp' && suggestions.length > 0) {
          event.preventDefault();
          setWiki((s) =>
            s
              ? { ...s, index: (s.index - 1 + suggestions.length) % suggestions.length }
              : s
          );
          return true;
        }
        if ((event.key === 'Enter' || event.key === 'Tab') && suggestions.length > 0) {
          event.preventDefault();
          const chosen = suggestions[Math.min(wikiState.index, suggestions.length - 1)];
          applyWikiTitle(chosen.title);
          return true;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          suppressedRef.current = true;
          setWiki(null);
          return true;
        }
      }
      const slashState = slashRef.current;
      if (slashState) {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setSlash((s) =>
            s ? { ...s, index: (s.index + 1) % SLASH_COMMANDS.length } : s
          );
          return true;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          setSlash((s) =>
            s
              ? { ...s, index: (s.index - 1 + SLASH_COMMANDS.length) % SLASH_COMMANDS.length }
              : s
          );
          return true;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          const chosen =
            SLASH_COMMANDS[Math.min(slashState.index, SLASH_COMMANDS.length - 1)];
          applySlashItem(chosen);
          return true;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          suppressedRef.current = true;
          setSlash(null);
          return true;
        }
      }
      return false;
    },
    handlePaste(_view, event) {
      const items = Array.from(event.clipboardData?.items || []);
      const fileItem = items.find((it) => it.kind === 'file');
      if (fileItem) {
        const file = fileItem.getAsFile();
        if (file) {
          event.preventDefault();
          propsRef.current.onUploadFile(file);
          return true;
        }
      }
      return false;
    },
    handleDrop(_view, event) {
      const file = event.dataTransfer?.files?.[0];
      if (file) {
        event.preventDefault();
        propsRef.current.onUploadFile(file);
        return true;
      }
      return false;
    },
    handleClick(_view, _pos, event) {
      if (!(event.metaKey || event.ctrlKey)) return false;
      const target = event.target as HTMLElement | null;
      const link = target?.closest('a[href]') as HTMLAnchorElement | null;
      if (link) {
        event.preventDefault();
        window.open(link.href, '_blank', 'noopener,noreferrer');
        return true;
      }
      const wikiEl = target?.closest('[data-wikilink]') as HTMLElement | null;
      if (wikiEl) {
        event.preventDefault();
        propsRef.current.onOpenWikiLink(
          wikiEl.getAttribute('data-wikilink') || wikiEl.textContent || ''
        );
        return true;
      }
      return false;
    },
  });

  const editor = useEditor(
    {
      extensions,
      content: initialDoc,
      immediatelyRender: false,
      editorProps: editorPropsRef.current,
      onUpdate: ({ editor: ed }) => {
        const md = ed.isEmpty ? '' : ed.getMarkdown();
        lastEmittedRef.current = md;
        refreshMenus();
        propsRef.current.onChange(md);
      },
      onSelectionUpdate: () => {
        refreshMenus();
      },
    },
    [extensions]
  );
  editorRef.current = editor;

  // Sync external content changes (undo/redo, AI edits, live notes, snapshot
  // restore). Typing emits onChange first, so echoes of our own edits are
  // ignored and untouched notes are never rewritten.
  useEffect(() => {
    const ed = editor;
    if (!ed) return;
    if (props.content === lastEmittedRef.current) return;
    const currentMd = ed.isEmpty ? '' : ed.getMarkdown();
    if (currentMd === props.content) {
      lastEmittedRef.current = props.content;
      return;
    }
    const sel = ed.state.selection;
    const docSize = ed.state.doc.content.size;
    const wasAtEnd = sel.to >= docSize - 1;
    const wasFocused = ed.isFocused;
    ed.commands.setContent(parseMarkdownToDoc(props.content), { emitUpdate: false });
    lastEmittedRef.current = props.content;
    if (ed.view) {
      const newSize = ed.state.doc.content.size;
      try {
        let nextSel;
        if (wasAtEnd && wasFocused) {
          nextSel = TextSelection.atEnd(ed.state.doc);
        } else {
          const f = Math.max(0, Math.min(sel.from, newSize));
          const t = Math.max(f, Math.min(sel.to, newSize));
          nextSel =
            f === t
              ? TextSelection.near(ed.state.doc.resolve(f))
              : TextSelection.create(ed.state.doc, f, t);
        }
        ed.view.dispatch(ed.state.tr.setSelection(nextSel));
      } catch {
        // Keep the default selection if it cannot be restored.
      }
    }
    refreshMenus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.content, editor]);

  const replaceRangeWithMarkdown = (from: number, to: number, markdown: string) => {
    const ed = editorRef.current;
    if (!ed) return;
    const docSize = ed.state.doc.content.size;
    const safeFrom = Math.max(0, Math.min(from, docSize));
    const safeTo = Math.max(safeFrom, Math.min(to, docSize));
    const docJson = parseMarkdownToDoc(markdown);
    const content = docJson.content ?? [];
    const isSingleParagraph = content.length === 1 && content[0].type === 'paragraph';
    if (isSingleParagraph) {
      const inline = content[0].content ?? [];
      if (inline.length === 0) {
        ed.chain().focus().deleteRange({ from: safeFrom, to: safeTo }).run();
      } else {
        ed.chain()
          .focus()
          .insertContentAt({ from: safeFrom, to: safeTo }, inline, { contentType: 'json' })
          .run();
      }
      return;
    }
    if (content.length === 0) {
      ed.chain().focus().deleteRange({ from: safeFrom, to: safeTo }).run();
      return;
    }
    ed.chain()
      .focus()
      .insertContentAt({ from: safeFrom, to: safeTo }, content, { contentType: 'json' })
      .run();
  };

  const format = (action: FormatAction) => {
    const ed = editorRef.current;
    if (!ed) return;
    propsRef.current.onBeforeEdit();
    const chain = ed.chain().focus();
    switch (action) {
      case 'h2':
        chain.toggleHeading({ level: 2 }).run();
        break;
      case 'bold':
        chain.toggleBold().run();
        break;
      case 'italic':
        chain.toggleItalic().run();
        break;
      case 'bullet':
        chain.toggleBulletList().run();
        break;
      case 'todo':
        chain.toggleTaskList().run();
        break;
      case 'quote':
        chain.toggleBlockquote().run();
        break;
      case 'code':
        chain.toggleCode().run();
        break;
      case 'hr':
        chain.setHorizontalRule().run();
        break;
      case 'wikilink': {
        const sel = ed.state.selection;
        if (!sel.empty) {
          const title = textBetween(ed.state.doc, sel.from, sel.to)
            .replace(/\s+/g, ' ')
            .trim();
          if (title) {
            replaceWikiRange(sel.from, sel.to, title);
            break;
          }
        }
        chain.insertContent('[[').run();
        refreshMenus();
        break;
      }
    }
  };

  const openImageSettings = (
    mode: 'full' | 'link',
    focus?: ImageSettingsFocus,
    pos?: number
  ) => {
    const ed = editorRef.current;
    if (!ed) return;
    const targetPos = pos ?? getSelectedImageNode(ed)?.pos;
    if (targetPos === undefined) return;
    if (!selectImageNode(ed, targetPos)) return;
    const selected = getSelectedImageNode(ed);
    if (!selected) return;
    setImageModal({ pos: selected.pos, mode, focus, attrs: selected.attrs });
  };

  const requestReplaceImageAt = (pos: number) => {
    const ed = editorRef.current;
    if (!ed || !selectImageNode(ed, pos)) return;
    if (propsRef.current.onRequestReplaceImage) {
      propsRef.current.onRequestReplaceImage(pos);
    }
  };

  const replaceImageAt = (pos: number, markdown: string) => {
    const ed = editorRef.current;
    if (!ed) return false;
    const nodeAt = ed.state.doc.nodeAt(pos);
    if (!nodeAt || nodeAt.type.name !== 'image') return false;
    // Only the uploaded file's own image node is accepted here; a non-image
    // upload returns false so the workspace attaches it as a plain file.
    const parsed = findFirstImageAttrs(parseMarkdownToDoc(markdown));
    if (!parsed || !isSafeImageSrc(parsed.src)) return false;
    const existing = imageAttrsFromNodeAttrs(nodeAt.attrs);
    propsRef.current.onBeforeEdit();
    return updateImageNode(ed, pos, {
      src: parsed.src,
      alt: parsed.alt || existing.alt,
      title: parsed.title ?? existing.title,
      width: existing.width,
      align: existing.align,
      link: existing.link ?? parsed.link,
    });
  };

  const imageActions: NoteEditorImageActions = {
    selectImage: (pos) => {
      const ed = editorRef.current;
      return ed ? selectImageNode(ed, pos) : false;
    },
    getSelectedImage: () => {
      const ed = editorRef.current;
      return ed ? getSelectedImageNode(ed) : null;
    },
    updateImage: (pos, patch) => {
      const ed = editorRef.current;
      if (!ed) return false;
      propsRef.current.onBeforeEdit();
      return updateImageNode(ed, pos, patch);
    },
    deleteImage: (pos) => {
      const ed = editorRef.current;
      if (!ed) return false;
      propsRef.current.onBeforeEdit();
      return deleteImageNode(ed, pos);
    },
    requestReplaceImage: (pos) => requestReplaceImageAt(pos),
    requestImageSettings: (mode, focus, pos) => openImageSettings(mode, focus, pos),
    replaceImageAt,
  };

  const saveImageSettings = (patch: ImageAttrPatch) => {
    const ed = editorRef.current;
    const modal = imageModal;
    if (!ed || !modal) {
      setImageModal(null);
      return;
    }
    propsRef.current.onBeforeEdit();
    const ok = updateImageNode(ed, modal.pos, patch);
    if (!ok) propsRef.current.onNotify?.('Could not update the image.');
    setImageModal(null);
    ed.commands.focus();
  };

  useImperativeHandle(
    ref,
    () => ({
      format,
      focus: () => {
        editorRef.current?.commands.focus();
      },
      focusEnd: () => {
        editorRef.current?.commands.focus('end');
      },
      scrollToBottom: () => {
        const el = scrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      },
      getMarkdown: () => {
        const ed = editorRef.current;
        if (!ed) return '';
        return ed.isEmpty ? '' : ed.getMarkdown();
      },
      getSelectedText: () => {
        const ed = editorRef.current;
        if (!ed) return '';
        const sel = ed.state.selection;
        if (sel.empty) return '';
        return textBetween(ed.state.doc, sel.from, sel.to);
      },
      getCurrentLineText: () => {
        const ed = editorRef.current;
        if (!ed) return '';
        return ed.state.selection.$from.parent.textContent;
      },
      getSelectionRange: () => {
        const ed = editorRef.current;
        if (!ed) return { from: 0, to: 0 };
        const sel = ed.state.selection;
        return { from: sel.from, to: sel.to };
      },
      restoreSelection: (from, to) => {
        const ed = editorRef.current;
        if (!ed || !ed.view) return;
        const max = ed.state.doc.content.size;
        const f = Math.max(0, Math.min(from, max));
        const t = Math.max(f, Math.min(to, max));
        try {
          const sel =
            f === t
              ? TextSelection.near(ed.state.doc.resolve(f))
              : TextSelection.create(ed.state.doc, f, t);
          ed.view.dispatch(ed.state.tr.setSelection(sel));
        } catch {
          // Ignore ranges that cannot be mapped onto the current document.
        }
      },
      insertMarkdown: (markdown: string) => {
        const ed = editorRef.current;
        if (!ed) return;
        const docJson = parseMarkdownToDoc(markdown);
        const blocks = docJson.content ?? [];
        if (blocks.length === 0) return;
        propsRef.current.onBeforeEdit();
        const isSingleParagraph = blocks.length === 1 && blocks[0].type === 'paragraph';
        if (isSingleParagraph) {
          const inline = blocks[0].content ?? [];
          if (inline.length === 0) return;
          ed.chain().focus().insertContent(inline, { contentType: 'json' }).run();
          return;
        }
        ed.chain().focus().insertContent(blocks, { contentType: 'json' }).run();
      },
      replaceSelectionWithMarkdown: (markdown, range) => {
        const ed = editorRef.current;
        if (!ed) return;
        const sel = range ?? { from: ed.state.selection.from, to: ed.state.selection.to };
        propsRef.current.onBeforeEdit();
        replaceRangeWithMarkdown(sel.from, sel.to, markdown);
      },
      startWikiLink: () => {
        const ed = editorRef.current;
        if (!ed) return;
        const sel = ed.state.selection;
        if (!sel.empty) {
          const title = textBetween(ed.state.doc, sel.from, sel.to)
            .replace(/\s+/g, ' ')
            .trim();
          if (title) {
            propsRef.current.onBeforeEdit();
            replaceWikiRange(sel.from, sel.to, title);
            return;
          }
        }
        propsRef.current.onBeforeEdit();
        ed.chain().focus().insertContent('[[').run();
        refreshMenus();
      },
      imageActions,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const handleContainerMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    // The mobile title/meta/tag block lives inside the scroll area; let its
    // inputs, buttons and menus handle their own clicks.
    if (target?.closest('.ProseMirror, [data-editor-scroll-header]')) return;
    e.preventDefault();
    editorRef.current?.commands.focus('end');
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  };

  const handleContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    const ed = editorRef.current;
    if (!ed || !ed.view) return;
    e.preventDefault();
    const target = e.target as HTMLElement | null;
    const sel = ed.state.selection;
    let image = findImageAtDomNode(ed, target);
    if (!image && sel instanceof NodeSelection) {
      image = getSelectedImageNode(ed);
    }
    if (image) {
      const { pos } = image;
      if (!(sel instanceof NodeSelection) || sel.from !== pos) {
        selectImageNode(ed, pos);
      }
      propsRef.current.onContextMenu({
        from: pos,
        to: pos + 1,
        text: '',
        hasSelection: false,
        clientX: e.clientX,
        clientY: e.clientY,
        image,
      });
      return;
    }
    let from = sel.from;
    let to = sel.to;
    if (sel.empty) {
      const pos = ed.view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos;
      if (typeof pos === 'number') {
        const word = wordRangeAt(ed.state.doc, pos);
        from = word.from;
        to = word.to;
        if (from !== to) {
          try {
            ed.view.dispatch(
              ed.state.tr.setSelection(TextSelection.create(ed.state.doc, from, to))
            );
          } catch {
            // Keep the collapsed selection.
          }
        }
      }
    }
    const hasSelection = to > from;
    const text = hasSelection ? textBetween(ed.state.doc, from, to) : '';
    propsRef.current.onContextMenu({
      from,
      to,
      text,
      hasSelection,
      clientX: e.clientX,
      clientY: e.clientY,
      image: null,
    });
  };

  const safeSlashIndex = slash
    ? Math.min(slash.index, Math.max(0, SLASH_COMMANDS.length - 1))
    : 0;
  const safeWikiIndex = wiki
    ? Math.min(wiki.index, Math.max(0, wikiSuggestions.length - 1))
    : 0;

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      <FloatingImageToolbar
        editor={editor}
        onBeforeEdit={() => propsRef.current.onBeforeEdit()}
        onRequestReplace={(pos) => imageActions.requestReplaceImage(pos)}
        onRequestSettings={(mode, focus, pos) => openImageSettings(mode, focus, pos)}
        onNotify={(message) => propsRef.current.onNotify?.(message)}
      />
      <ImageSettingsModal
        open={Boolean(imageModal)}
        mode={imageModal?.mode ?? 'full'}
        focus={imageModal?.focus}
        attrs={imageModal?.attrs ?? null}
        onClose={() => {
          setImageModal(null);
          editorRef.current?.commands.focus();
        }}
        onSave={saveImageSettings}
      />
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto px-2 -mx-2"
        onMouseDown={handleContainerMouseDown}
        onDragOver={handleDragOver}
      >
        {props.scrollHeader ? (
          <div data-editor-scroll-header>{props.scrollHeader}</div>
        ) : null}
        <div className="min-h-full flex flex-col" onContextMenu={handleContextMenu}>
          <EditorContent
            editor={editor}
            className="flex-1 min-h-0 flex flex-col text-sm leading-7"
          />
        </div>
      </div>

      {slash && (
        <div
          className="absolute left-0 top-2 z-20 w-56 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-xl py-1 text-xs animate-menu-in"
          role="listbox"
          aria-label="Insert block"
        >
          <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-ink-400">
            Insert Block
          </div>
          {SLASH_COMMANDS.map((cmd, idx) => (
            <button
              key={cmd.id}
              type="button"
              role="option"
              aria-selected={idx === safeSlashIndex}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setSlash((s) => (s ? { ...s, index: idx } : s))}
              onClick={() => applySlashItem(cmd)}
              className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between ${
                idx === safeSlashIndex
                  ? 'bg-paper-100 dark:bg-ink-800'
                  : 'hover:bg-paper-100 dark:hover:bg-ink-800'
              }`}
            >
              <span className="font-medium">{cmd.label}</span>
              <span className="text-[10px] text-ink-400">{cmd.hint}</span>
            </button>
          ))}
        </div>
      )}

      {wiki && (
        <div
          className="absolute left-0 top-2 z-20 w-64 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-xl py-1 text-xs animate-menu-in"
          role="listbox"
          aria-label="Link note"
        >
          <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-ink-400">
            Link Note [[...]]
          </div>
          {wikiSuggestions.length === 0 ? (
            <div className="px-2.5 py-2 text-[11px] text-ink-400">No matching notes</div>
          ) : (
            wikiSuggestions.map((n, idx) => (
              <button
                key={n.id}
                type="button"
                role="option"
                aria-selected={idx === safeWikiIndex}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setWiki((s) => (s ? { ...s, index: idx } : s))}
                onClick={() => applyWikiTitle(n.title)}
                className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 ${
                  idx === safeWikiIndex
                    ? 'bg-paper-100 dark:bg-ink-800'
                    : 'hover:bg-paper-100 dark:hover:bg-ink-800'
                }`}
              >
                <span className="font-medium truncate">{n.title}</span>
                <span className="text-[10px] text-ink-400 shrink-0">{n.folder}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
});
