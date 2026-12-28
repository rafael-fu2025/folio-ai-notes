import type { AnyExtension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Paragraph } from '@tiptap/extension-paragraph';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Image } from '@tiptap/extension-image';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import { WikiLink } from './wikiLink';

export const NOTE_EDITOR_PLACEHOLDER =
  'Write anything… Type / for commands or [[Note Title]] to link a note.';

/**
 * Paragraph variant whose Markdown parser keeps inline images inside the
 * paragraph. The stock Paragraph lifts a lone image to a top-level block,
 * which is invalid for the document schema when Image is configured inline.
 */
const NoteParagraph = Paragraph.extend({
  parseMarkdown(token, helpers) {
    const content = helpers.parseInline(token.tokens || []);
    return helpers.createNode('paragraph', undefined, content);
  },
});

export interface NoteEditorExtensionOptions {
  placeholder?: string;
}

/**
 * Extensions for the formatted note editor.
 *
 * Notes are stored as Markdown, so the Markdown extension converts the stored
 * string into the rich document and serializes edits back to Markdown. Single
 * newlines stay visible line breaks (`breaks: true`). TipTap's own history is
 * disabled because the workspace keeps per-note Undo/Redo stacks.
 */
export function buildNoteEditorExtensions(
  options: NoteEditorExtensionOptions = {}
): AnyExtension[] {
  return [
    StarterKit.configure({
      undoRedo: false,
      underline: false,
      paragraph: false,
      trailingNode: false,
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        markdownLinks: true,
      },
    }),
    NoteParagraph,
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit,
    Image.configure({ inline: true }),
    WikiLink,
    Placeholder.configure({
      placeholder: options.placeholder ?? NOTE_EDITOR_PLACEHOLDER,
    }),
    Markdown.configure({
      indentation: { style: 'space', size: 2 },
      markedOptions: { breaks: true },
    }),
  ];
}
