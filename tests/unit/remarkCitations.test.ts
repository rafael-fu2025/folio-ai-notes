import { describe, expect, it } from 'vitest';
import { remarkCitations } from '@/lib/remarkCitations';

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
}

function collectLinks(node: MdNode, out: MdNode[] = []): MdNode[] {
  if (node.type === 'link') out.push(node);
  for (const child of node.children || []) collectLinks(child, out);
  return out;
}

describe('remarkCitations', () => {
  it('converts [n] markers into citation links while leaving other text intact', () => {
    const tree: MdNode = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [{ type: 'text', value: 'Answer with [1] and [2] plus [not] text.' }],
        },
      ],
    };
    remarkCitations()(tree);
    const links = collectLinks(tree);
    expect(links.map((l) => l.url)).toEqual(['citation:1', 'citation:2']);
    expect(links[0].children?.[0]?.value).toBe('[1]');
    const textValues = (tree.children?.[0]?.children || [])
      .filter((c) => c.type === 'text')
      .map((c) => c.value)
      .join('');
    expect(textValues).toContain('plus [not] text.');
  });

  it('handles nested inline formatting', () => {
    const tree: MdNode = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [
            {
              type: 'strong',
              children: [{ type: 'text', value: 'Bold claim [3]' }],
            },
          ],
        },
      ],
    };
    remarkCitations()(tree);
    const links = collectLinks(tree);
    expect(links).toHaveLength(1);
    expect(links[0].url).toBe('citation:3');
  });
});
