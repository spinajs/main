import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { diagramHtml, diagramKey, mermaidAsCode, mermaidBlocks, prerenderDiagrams, readDiagram, renameSvgId, type MermaidCache, type RenderBatch } from '../src/markdown/mermaid.ts';

const dirs: string[] = [];
async function cache(): Promise<MermaidCache> {
  const dir = await mkdtemp(join(tmpdir(), 'ds-mermaid-'));
  dirs.push(dir);
  return { dir: join(dir, 'cache'), rendererVersion: 'test-1' };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function fakeRender(calls: string[][]): RenderBatch {
  return (diagrams, theme) => {
    calls.push([theme, ...diagrams]);
    return Promise.resolve(
      diagrams.map((code, index) => (code.includes('broken') ? new Error('Parse error') : { id: `mermaid-${theme}-${index}`, svg: `<svg id="mermaid-${theme}-${index}"><style>#mermaid-${theme}-${index} .a{}</style><marker id="mermaid-${theme}-${index}-arrowhead"/>${code}</svg>` })),
    );
  };
}

describe('mermaid cache', () => {
  it('renders misses once per theme with stable ids and serves hits from disk', async () => {
    const store = await cache();
    const calls: string[][] = [];
    expect(await prerenderDiagrams(['A->>B', 'A->>B', 'C->>D'], store, fakeRender(calls))).toEqual([]);
    expect(calls).toEqual([['light', 'A->>B', 'C->>D'], ['dark', 'A->>B', 'C->>D']]);
    const key = diagramKey('C->>D', store).slice(0, 12);
    expect(await readDiagram('C->>D', store)).toEqual({
      light: `<svg id="mmd-${key}-light"><style>#mmd-${key}-light .a{}</style><marker id="mmd-${key}-light-arrowhead"/>C->>D</svg>`,
      dark: `<svg id="mmd-${key}-dark"><style>#mmd-${key}-dark .a{}</style><marker id="mmd-${key}-dark-arrowhead"/>C->>D</svg>`,
    });
    expect(await prerenderDiagrams(['A->>B'], store, fakeRender(calls))).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it('reports diagrams that fail to render and caches nothing for them', async () => {
    const store = await cache();
    const failures = await prerenderDiagrams(['sequenceDiagram broken'], store, fakeRender([]));
    expect(failures).toEqual(['sequenceDiagram broken: Parse error']);
    expect(await readDiagram('sequenceDiagram broken', store)).toBeUndefined();
  });

  it('changes keys when the renderer version changes', async () => {
    const store = await cache();
    expect(diagramKey('A', store)).not.toBe(diagramKey('A', { ...store, rendererVersion: 'test-2' }));
  });
});

describe('mermaid helpers', () => {
  it('renames an id without touching longer ids that share its prefix', () => {
    expect(renameSvgId('#mermaid-light-1 #mermaid-light-10 #mermaid-light-1-x', 'mermaid-light-1', 'n')).toBe('#n #mermaid-light-10 #n-x');
  });

  it('wraps both themes and keeps them out of the search index', () => {
    expect(diagramHtml({ light: '<svg>l</svg>', dark: '<svg>d</svg>' })).toBe(
      '<figure class="mermaid-diagram" data-pagefind-ignore="all"><div class="mermaid-light"><svg>l</svg></div><div class="mermaid-dark"><svg>d</svg></div></figure>',
    );
  });

  it('finds mermaid fences only', () => {
    expect(mermaidBlocks('```mermaid\nA->>B\n```\n\n```ts\nx\n```\n')).toEqual(['A->>B']);
  });

  it('turns the given mermaid fences into plain code and keeps the others', () => {
    const markdown = 'Intro.\n\n```mermaid\nA->>B: a; b\n```\n\n~~~ mermaid\nC->>D\n~~~\n';
    expect(mermaidAsCode(markdown, new Set(['A->>B: a; b']))).toBe('Intro.\n\n```text\nA->>B: a; b\n```\n\n~~~ mermaid\nC->>D\n~~~\n');
  });
});
