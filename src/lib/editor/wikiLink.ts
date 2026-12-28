import { Node, mergeAttributes, nodeInputRule } from '@tiptap/core';

/** Matches a completed wiki-link such as `[[Meeting Notes]]`. */
export const WIKI_LINK_PATTERN = /\[\[([^\[\]\n]+)\]\]/g;

export interface WikiLinkOptions {
  HTMLAttributes: Record<string, unknown>;
}

/**
 * Inline atom node that renders `[[Note Title]]` as a single formatted token.
 *
 * Markdown stays the storage format: the node parses from and serializes back
 * to the exact `[[Title]]` syntax, and code spans / fenced code blocks keep
 * their literal text because marked's codespan rule runs before inline
 * tokenizers in the surrounding text.
 */
export const WikiLink = Node.create<WikiLinkOptions>({
  name: 'wikiLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addOptions() {
    return { HTMLAttributes: {} };
  },

  addAttributes() {
    return {
      title: {
        default: '',
        parseHTML: (element) =>
          element.getAttribute('data-wikilink') || element.textContent || '',
        renderHTML: (attributes) => ({
          'data-wikilink': (attributes.title as string) || '',
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-wikilink]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes),
      (node.attrs.title as string) || '',
    ];
  },

  renderText({ node }) {
    return `[[${(node.attrs.title as string) || ''}]]`;
  },

  markdownTokenName: 'wikilink',

  markdownTokenizer: {
    name: 'wikilink',
    level: 'inline',
    start(src: string) {
      return src.indexOf('[[');
    },
    tokenize(src: string) {
      const match = /^\[\[([^\[\]\n]+)\]\]/.exec(src);
      if (!match) return undefined;
      return {
        type: 'wikilink',
        raw: match[0],
        title: match[1].trim(),
      };
    },
  },

  parseMarkdown(token, helpers) {
    return helpers.createNode('wikiLink', {
      title: ((token.title as string) || '').trim(),
    });
  },

  renderMarkdown(node) {
    return `[[${(node.attrs?.title as string) || ''}]]`;
  },

  addInputRules() {
    return [
      nodeInputRule({
        find: /\[\[([^\[\]\n]+)\]\]$/,
        type: this.type,
        getAttributes: (match) => ({ title: (match[1] || '').trim() }),
      }),
    ];
  },
});
