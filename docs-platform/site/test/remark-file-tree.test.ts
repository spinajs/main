import { parseMarkdown } from '@docs-platform/model/content-rules';
import { describe, expect, it } from 'vitest';
import { remarkFileTree } from '../src/markdown/remark-file-tree.ts';

describe('remarkFileTree', () => {
  it('renders a tree fence as nested folders and files with comments', () => {
    const tree = parseMarkdown('```tree\nmy-app/\n  src/\n    app.ts  # entry\n```\n');
    remarkFileTree()(tree);
    const [node] = tree.children;
    expect(node?.type === 'html' ? node.value : '').toBe(
      '<div class="dp-file-tree"><ul><li class="dp-folder"><span>my-app/</span><ul><li class="dp-folder"><span>src/</span><ul><li class="dp-file"><span>app.ts</span><span class="dp-comment">entry</span></li></ul></li></ul></li></ul></div>',
    );
  });

  it('closes the nested lists when a line steps back up', () => {
    const tree = parseMarkdown('```tree\na/\n  b/\n    c.ts\nd.ts\n```\n');
    remarkFileTree()(tree);
    const [node] = tree.children;
    expect(node?.type === 'html' ? node.value : '').toBe(
      '<div class="dp-file-tree"><ul><li class="dp-folder"><span>a/</span><ul><li class="dp-folder"><span>b/</span><ul><li class="dp-file"><span>c.ts</span></li></ul></li></ul></li><li class="dp-file"><span>d.ts</span></li></ul></div>',
    );
  });

  it('escapes names', () => {
    const tree = parseMarkdown('```tree\n<b>.ts\n```\n');
    remarkFileTree()(tree);
    const [node] = tree.children;
    expect(node?.type === 'html' ? node.value : '').toContain('<span>&lt;b&gt;.ts</span>');
  });
});
