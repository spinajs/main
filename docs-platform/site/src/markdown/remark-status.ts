import { readStatusLine } from '@docs-platform/model/markdown-conventions';
import type { Root } from 'mdast';
import { visit } from 'unist-util-visit';

/**
 * A `Status: ...` paragraph right below an H2-H6 marks that heading for rehypeStatusBadges. Below the H1 only the
 * words go: Starlight renders the page title from entry data, and PageTitle shows the page badge.
 */
export function remarkStatus() {
  return (tree: Root): void => {
    visit(tree, 'paragraph', (node, index, parent) => {
      if (index === undefined || parent === undefined) return;
      const heading = parent.children[index - 1];
      if (heading?.type !== 'heading') return;
      const line = readStatusLine(node);
      const lead = node.children[0];
      if (!line || lead?.type !== 'text') return;

      if (heading.depth > 1) {
        heading.data = { ...heading.data, hProperties: { dataStatus: line.status, ...(line.since === undefined ? {} : { dataSince: line.since }) } };
      }
      const rest = lead.value.slice(line.prefixLength);
      if (rest === '') node.children.shift();
      else lead.value = rest;
      if (node.children.length > 0) return;
      parent.children.splice(index, 1);
      return index;
    });
  };
}
