import { parseMarkdown } from '@docs-platform/model/content-rules';
import { describe, expect, it } from 'vitest';
import { remarkStatus } from '../src/markdown/remark-status.ts';

describe('remarkStatus', () => {
  it('marks the heading and keeps the sentence after the status words', () => {
    const tree = parseMarkdown('## `cfg()`\n\nStatus: Deprecated. Use `config()` instead.\n\nText.\n');
    remarkStatus()(tree);
    const [heading, rest] = tree.children;
    expect(heading?.data).toMatchObject({ hProperties: { dataStatus: 'deprecated' } });
    expect(JSON.stringify(rest)).toContain('Use ');
    expect(JSON.stringify(rest)).not.toContain('Status:');
  });

  it('drops a status paragraph that holds only the status words', () => {
    const tree = parseMarkdown('## A\n\nStatus: New in 4.1\n\nText.\n');
    remarkStatus()(tree);
    expect(tree.children.map((node) => node.type)).toEqual(['heading', 'paragraph']);
    expect(tree.children[0]?.data).toMatchObject({ hProperties: { dataStatus: 'new', dataSince: '4.1' } });
  });

  it('removes the page status below the title without marking the title', () => {
    const tree = parseMarkdown('# Page\n\nStatus: Experimental\n\nText.\n');
    remarkStatus()(tree);
    expect(tree.children.map((node) => node.type)).toEqual(['heading', 'paragraph']);
    expect(tree.children[0]?.data).toBeUndefined();
  });
});
