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

  it('names the version of a New badge', () => {
    const tree: Root = {
      type: 'root',
      children: [{ type: 'element', tagName: 'h3', properties: { dataStatus: 'new', dataSince: '4.1' }, children: [{ type: 'text', value: 'retry()' }] }],
    };
    rehypeStatusBadges()(tree);
    expect(JSON.stringify(tree)).toContain('"value":"New in 4.1"');
  });
});
