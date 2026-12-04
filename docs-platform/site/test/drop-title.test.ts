import type { Root } from 'hast';
import { describe, expect, it } from 'vitest';
import { rehypeDropTitle } from '../src/markdown/drop-title.ts';

function heading(tagName: string, id: string): Root['children'][number] {
  return { type: 'element', tagName, properties: { id }, children: [{ type: 'text', value: id }] };
}

describe('rehypeDropTitle', () => {
  it('removes the first element when it is an h1 and keeps later ids', () => {
    const tree: Root = { type: 'root', children: [{ type: 'text', value: '\n' }, heading('h1', 'configuration'), heading('h2', 'configuration-1')] };
    rehypeDropTitle()(tree);
    expect(tree.children).toEqual([{ type: 'text', value: '\n' }, heading('h2', 'configuration-1')]);
  });

  it('leaves a document alone when its first element is not an h1', () => {
    const tree: Root = { type: 'root', children: [heading('h2', 'a'), heading('h1', 'b')] };
    rehypeDropTitle()(tree);
    expect(tree.children).toHaveLength(2);
  });
});
