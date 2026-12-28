import { getSchema, type AnyExtension, type JSONContent } from '@tiptap/core';
import {
  Fragment,
  type Mark,
  type MarkType,
  type Node as ProseMirrorNode,
  type Schema,
} from '@tiptap/pm/model';
import { MarkdownManager } from '@tiptap/markdown';
import { buildNoteEditorExtensions } from './extensions';

/**
 * Markdown ⇄ rich-document conversion for the note editor.
 *
 * The Markdown extension parses stored notes into a TipTap/ProseMirror
 * document and serializes edits back to Markdown. Some hand-written Markdown
 * shapes (an empty blockquote `> `, a bare reference definition `[ref]: url`)
 * produce schema-invalid or empty documents, and TipTap would otherwise fall
 * back to an empty document — losing the note's text. This module repairs
 * parsed JSON against the real schema and falls back to a plain-text
 * paragraph whenever the parsed document would carry no content.
 */

const DEFAULT_EXTENSIONS = buildNoteEditorExtensions();

let cachedSchema: Schema | null = null;
let cachedSchemaExtensions: AnyExtension[] | null = null;
let cachedManager: MarkdownManager | null = null;
let cachedManagerExtensions: AnyExtension[] | null = null;

function schemaFor(extensions: AnyExtension[]): Schema {
  if (!cachedSchema || cachedSchemaExtensions !== extensions) {
    cachedSchema = getSchema(extensions);
    cachedSchemaExtensions = extensions;
  }
  return cachedSchema;
}

function managerFor(extensions: AnyExtension[]): MarkdownManager {
  if (!cachedManager || cachedManagerExtensions !== extensions) {
    cachedManager = new MarkdownManager({
      extensions,
      indentation: { style: 'space', size: 2 },
      markedOptions: { breaks: true },
    });
    cachedManagerExtensions = extensions;
  }
  return cachedManager;
}

/** Build inline content (text with marks, inline atoms) for a textblock. */
function buildInlineContent(
  schema: Schema,
  type: { allowsMarkType?: (mark: MarkType) => boolean },
  rawChildren: JSONContent[]
): ProseMirrorNode[] {
  const inline: ProseMirrorNode[] = [];
  for (const child of rawChildren) {
    if (!child || typeof child !== 'object') continue;
    if (child.type === 'text') {
      const text = typeof child.text === 'string' ? child.text : '';
      if (!text) continue;
      const marks: Mark[] = [];
      for (const rawMark of child.marks ?? []) {
        const markType = rawMark?.type ? schema.marks[rawMark.type] : undefined;
        if (!markType) continue;
        if (typeof type.allowsMarkType === 'function' && !type.allowsMarkType(markType)) continue;
        try {
          marks.push(markType.create(rawMark.attrs ?? {}));
        } catch {
          // Drop marks that do not match the schema.
        }
      }
      try {
        inline.push(schema.text(text, marks));
      } catch {
        // Skip text that the schema cannot represent.
      }
      continue;
    }
    const nodeType = child.type ? schema.nodes[child.type] : undefined;
    if (nodeType?.isInline) {
      const node = buildNode(schema, child);
      if (node) inline.push(node);
    }
  }
  return inline;
}

/** Build a valid block node from parsed JSON, repairing children as needed. */
function buildNode(schema: Schema, json: JSONContent): ProseMirrorNode | null {
  if (!json || typeof json !== 'object' || typeof json.type !== 'string') return null;
  if (json.type === 'text') {
    if (typeof json.text !== 'string' || !json.text) return null;
    return schema.text(json.text);
  }
  const type = schema.nodes[json.type];
  if (!type) return null;
  const rawChildren = Array.isArray(json.content) ? json.content : [];

  if (type.isTextblock) {
    const inline = buildInlineContent(schema, type, rawChildren);
    try {
      return type.createAndFill(json.attrs ?? {}, Fragment.fromArray(inline)) ?? null;
    } catch {
      return null;
    }
  }

  if (type.isInline || !type.spec.content) {
    try {
      return type.createAndFill(json.attrs ?? {}) ?? null;
    } catch {
      return null;
    }
  }

  // Container block: keep only children that fit the content expression,
  // inserting required fill nodes before them.
  const kept: ProseMirrorNode[] = [];
  let match = type.contentMatch;
  for (const rawChild of rawChildren) {
    const child = buildNode(schema, rawChild);
    if (!child || !child.isBlock) continue;
    let next = match.matchType(child.type);
    if (!next) {
      const fill = match.fillBefore(Fragment.from(child), false);
      if (fill) {
        const afterFill = match.matchFragment(fill);
        next = afterFill ? afterFill.matchType(child.type) : null;
        if (next) fill.forEach((node) => kept.push(node));
      }
    }
    if (!next) continue;
    kept.push(child);
    match = next;
  }
  const tail = match.fillBefore(Fragment.empty, true);
  if (tail) tail.forEach((node) => kept.push(node));
  try {
    return (
      type.createAndFill(json.attrs ?? {}, Fragment.fromArray(kept)) ??
      type.createAndFill(json.attrs ?? {}) ??
      null
    );
  } catch {
    return null;
  }
}

function hasRenderableContent(doc: ProseMirrorNode): boolean {
  if (doc.textContent.trim()) return true;
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (node.isAtom || node.isLeaf) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

/**
 * Parse stored Markdown into a schema-valid TipTap document JSON.
 *
 * Never loses the note's text: when the parsed document is empty or invalid
 * (e.g. `> ` or a bare `[ref]: url` definition), the original Markdown is
 * kept as a plain-text paragraph instead.
 */
export function parseMarkdownToDoc(
  markdown: string,
  extensions: AnyExtension[] = DEFAULT_EXTENSIONS
): JSONContent {
  const schema = schemaFor(extensions);
  const manager = managerFor(extensions);
  const source = markdown ?? '';
  const docType = schema.nodes.doc;
  const parsed = manager.parse(source);

  const blocks: ProseMirrorNode[] = [];
  for (const child of parsed.content ?? []) {
    const node = buildNode(schema, child);
    if (node && node.isBlock) blocks.push(node);
  }

  let doc = docType.createAndFill({}, Fragment.fromArray(blocks)) ?? docType.createAndFill();
  if (!doc) {
    // The document type is always creatable; this is only a defensive fallback.
    return { type: 'doc', content: [{ type: 'paragraph' }] };
  }

  if (!hasRenderableContent(doc) && source.trim()) {
    const text = source.replace(/\r\n?/g, '\n');
    const paragraph = schema.nodes.paragraph.create({}, schema.text(text));
    doc = docType.createAndFill({}, Fragment.fromArray([paragraph])) ?? doc;
  }

  return doc.toJSON() as JSONContent;
}

/**
 * Parse Markdown that is being inserted into the document (AI output,
 * attachment snippets, pasted blocks) into schema-valid block nodes.
 */
export function parseMarkdownBlocks(
  markdown: string,
  extensions: AnyExtension[] = DEFAULT_EXTENSIONS
): ProseMirrorNode[] {
  const schema = schemaFor(extensions);
  const doc = parseMarkdownToDoc(markdown, extensions);
  const blocks: ProseMirrorNode[] = [];
  for (const child of doc.content ?? []) {
    const node = buildNode(schema, child);
    if (node && node.isBlock) blocks.push(node);
  }
  return blocks;
}

/**
 * Parse Markdown into inline nodes (text with marks, inline atoms) for
 * replacing a selection inside a paragraph (e.g. "Tighten selection").
 */
export function parseMarkdownInline(
  markdown: string,
  extensions: AnyExtension[] = DEFAULT_EXTENSIONS
): JSONContent[] {
  const schema = schemaFor(extensions);
  const doc = parseMarkdownToDoc(markdown, extensions);
  const paragraphType = schema.nodes.paragraph;
  const inline: JSONContent[] = [];

  const collect = (raw: JSONContent[]) => {
    for (const child of raw) {
      if (!child || typeof child !== 'object') continue;
      if (child.type === 'paragraph' || child.type === 'heading') {
        collect(child.content ?? []);
        continue;
      }
      if (child.type === 'text') {
        if (typeof child.text === 'string' && child.text) {
          const marks = (child.marks ?? []).filter((m) => m?.type && schema.marks[m.type]);
          inline.push({ type: 'text', text: child.text, ...(marks.length ? { marks } : {}) });
        }
        continue;
      }
      const nodeType = child.type ? schema.nodes[child.type] : undefined;
      if (nodeType?.isInline) {
        inline.push(child);
      } else if (child.content) {
        collect(child.content);
      }
    }
  };
  collect(doc.content ?? []);
  // Normalize through the schema so the caller can insert the result directly.
  const normalized = buildInlineContent(schema, paragraphType, inline);
  return normalized.map((node) => node.toJSON() as JSONContent);
}

/** Reset cached schema/manager instances (tests only). */
export function resetMarkdownDocCaches(): void {
  cachedSchema = null;
  cachedSchemaExtensions = null;
  cachedManager = null;
  cachedManagerExtensions = null;
}
