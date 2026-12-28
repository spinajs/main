import type { Root } from 'hast';
import { SKIP, visit } from 'unist-util-visit';

/** The inner box scrolls; the outer one holds the hint, which must not scroll away. */
export function rehypeTables() {
  return (tree: Root): void => {
    visit(tree, 'element', (node, index, parent) => {
      if (node.tagName !== 'table' || index === undefined || parent === undefined) return;
      parent.children[index] = {
        type: 'element',
        tagName: 'div',
        properties: { className: ['dp-table'] },
        children: [{ type: 'element', tagName: 'div', properties: { className: ['dp-table-scroll'] }, children: [node] }],
      };
      return SKIP;
    });
  };
}
