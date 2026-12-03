import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMarkdown } from '@docs-platform/model/content-rules';
import { afterEach, describe, expect, it } from 'vitest';
import { prerenderDiagrams, type MermaidCache } from '../src/markdown/mermaid.ts';
import { remarkMermaid } from '../src/markdown/remark-mermaid.ts';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function cache(): Promise<MermaidCache> {
  const dir = await mkdtemp(join(tmpdir(), 'ds-remark-mermaid-'));
  dirs.push(dir);
  return { dir, rendererVersion: 'test' };
}

describe('remarkMermaid', () => {
  it('replaces prerendered mermaid fences with the SVG pair and leaves other code alone', async () => {
    const store = await cache();
    await prerenderDiagrams(['A->>B'], store, (diagrams, theme) => Promise.resolve(diagrams.map((_, i) => ({ id: `mermaid-${theme}-${i}`, svg: `<svg>${theme}</svg>` }))));
    const tree = parseMarkdown('```mermaid\nA->>B\n```\n\n```ts\nconst a = 1;\n```\n');
    await remarkMermaid({ cache: store })(tree);
    expect(tree.children.map((node) => node.type)).toEqual(['html', 'code']);
    const [first] = tree.children;
    expect(first?.type === 'html' ? first.value : undefined).toContain('<svg>dark</svg>');
  });

  it('fails loudly for a diagram the loader did not prerender', async () => {
    const tree = parseMarkdown('```mermaid\nC->>D\n```\n');
    await expect(remarkMermaid({ cache: await cache() })(tree)).rejects.toThrow('not prerendered: C->>D');
  });
});
