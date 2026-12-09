import { parseMarkdown } from '@docs-platform/model/content-rules';
import { describe, expect, it } from 'vitest';
import { remarkCodeTabs } from '../src/markdown/remark-code-tabs.ts';

describe('remarkCodeTabs', () => {
  it('groups adjacent titled blocks into one tab set labelled by their titles', () => {
    const tree = parseMarkdown('```ts title="src/controllers/invoices.ts"\nexport {};\n```\n```ts title="src/index.ts"\nexport {};\n```\n');
    remarkCodeTabs()(tree);
    expect(tree.children).toHaveLength(1);
    expect(tree.children[0]?.data).toMatchObject({ hName: 'div', hProperties: { className: ['dp-code-tabs'] } });
    const json = JSON.stringify(tree.children[0]);
    expect(json).toContain('"value":"src/controllers/invoices.ts"');
    expect(json).toContain('"role":"tab"');
    expect(json).not.toContain('title=');
  });

  it('leaves a single titled block and blocks separated by text alone', () => {
    const tree = parseMarkdown('```ts title="a.ts"\nexport {};\n```\n\nThen:\n\n```ts title="b.ts"\nexport {};\n```\n');
    remarkCodeTabs()(tree);
    expect(tree.children.map((node) => node.type)).toEqual(['code', 'paragraph', 'code']);
  });
});
