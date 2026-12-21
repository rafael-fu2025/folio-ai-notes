/**
 * Remark plugin: turn inline `[1]`, `[2]` markers in assistant text into links
 * using the custom `citation:` scheme so the chat UI can render them as
 * clickable citation buttons.
 */

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
  data?: Record<string, unknown>;
}

export function remarkCitations() {
  return (tree: MdNode): void => {
    const visit = (node: MdNode): void => {
      if (!node.children) return;
      const next: MdNode[] = [];
      for (const child of node.children) {
        if (
          child.type === 'text' &&
          typeof child.value === 'string' &&
          /\[\d+\]/.test(child.value)
        ) {
          const parts = child.value.split(/(\[\d+\])/g);
          for (const part of parts) {
            const match = /^\[(\d+)\]$/.exec(part);
            if (match) {
              next.push({
                type: 'link',
                url: `citation:${match[1]}`,
                children: [{ type: 'text', value: part }],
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
