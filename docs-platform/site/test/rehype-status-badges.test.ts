import type { Root } from 'hast';
import { describe, expect, it } from 'vitest';
import { rehypeStatusBadges } from '../src/markdown/rehype-status-badges.ts';

describe('rehypeStatusBadges', () => {
  it('appends a badge after the heading text and keeps its id', () => {
    const tree: Root = {
      type: 'root',
      children: [{ type: 'element', tagName: 'h2', properties: { id: 'cfg', dataStatus: 'deprecated' }, children: [{ type: 'text', value: 'cfg()' }] }],
    };
    rehypeStatusBadges()(tree);
    expect(tree.children[0]).toMatchObject({
      properties: { id: 'cfg' },
      children: [
        { type: 'text', value: 'cfg()' },
        { type: 'element', tagName: 'span', properties: { className: ['dp-badge', 'dp-badge--deprecated'] }, children: [{ type: 'text', value: 'Deprecated' }] },
      ],
    });
  });
});
