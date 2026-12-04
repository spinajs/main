import type { Code, Parent, Root } from 'mdast';
import { visit } from 'unist-util-visit';
import { diagramHtml, readDiagram, type MermaidCache } from './mermaid.ts';

export interface RemarkMermaidOptions {
  cache: MermaidCache;
}

/** Reads SVGs the loader prerendered in one browser session; rendering here would start a browser per page. */
export function remarkMermaid(options: RemarkMermaidOptions) {
  return async (tree: Root): Promise<void> => {
    const blocks: { node: Code; index: number; parent: Parent }[] = [];
    visit(tree, 'code', (node, index, parent) => {
      if (node.lang === 'mermaid' && index !== undefined && parent !== undefined) blocks.push({ node, index, parent });
    });
    for (const { node, index, parent } of blocks) {
      const svgs = await readDiagram(node.value, options.cache);
      if (svgs === undefined) throw new Error(`Mermaid diagram not prerendered: ${node.value.split('\n', 1)[0] ?? ''}`);
      parent.children[index] = { type: 'html', value: diagramHtml(svgs) };
    }
  };
}
