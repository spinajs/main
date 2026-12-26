import { parseMarkdown } from '@docs-platform/model/content-rules';
import type { Root } from 'mdast';
import { describe, expect, it } from 'vitest';
import { remarkPackageSections } from '../src/markdown/remark-package-sections.ts';

function runOn(path: string, ...lines: string[]): Root {
  const tree = parseMarkdown(lines.join('\n'));
  remarkPackageSections()(tree, { path });
  return tree;
}

const run = (...lines: string[]): Root => runOn('docs/a/README.md', ...lines);

const types = (tree: Root): string[] => tree.children.map((node) => (node.type === 'code' ? `code ${node.meta ?? '-'}` : node.type));

describe('remarkPackageSections', () => {
  it('titles the npm command directly under Install and nothing else', () => {
    expect(types(run('## Install', '', '```sh', 'npm install a', '```', '', '```sh', 'npm install b', '```'))).toEqual(['heading', 'code title="npm"', 'code -']);
    expect(types(run('## Install', '', '```json', '{}', '```'))).toEqual(['heading', 'code -']);
    expect(types(run('## Other', '', '```sh', 'npm install a', '```'))).toEqual(['heading', 'code -']);
  });

  it('leaves other pages alone', () => {
    expect(types(runOn('docs/a/14-install.md', '## Install', '', '```sh', 'npm install a', '```', '', '## Not in this package', '', 'Text.'))).toEqual(['heading', 'code -', 'heading', 'paragraph']);
  });

  it('makes a box with the anchor of the heading from "Not in this package" and its text', () => {
    const { children } = run('## Not in this package', '', 'Text.', '', '- a', '', '```ts', 'b;', '```', '', '## Next');
    expect(children.map(({ type }) => type)).toEqual(['blockquote', 'code', 'heading']);
    expect(children[0]?.data).toMatchObject({ hName: 'aside', hProperties: { id: 'not-in-this-package', className: ['starlight-aside', 'starlight-aside--note'], ariaLabel: 'Not in this package' } });
    expect(JSON.stringify(children[0])).toContain('"value":"Text."');
  });
});
