import { createMermaidRenderer } from 'mermaid-isomorphic';
import { DIAGRAM_CONFIG } from '../theme/diagram-theme.ts';
import type { RenderBatch } from './mermaid.ts';

export function playwrightRenderBatch(): RenderBatch {
  const renderer = createMermaidRenderer();
  return async (diagrams, theme) => {
    const results = await renderer([...diagrams], { prefix: `mermaid-${theme}`, mermaidConfig: DIAGRAM_CONFIG[theme] });
    return results.map((result) => (result.status === 'fulfilled' ? { id: result.value.id, svg: result.value.svg } : toError(result.reason)));
  };
}

function toError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}
