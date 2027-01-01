import type { Root } from 'hast';
import { visit } from 'unist-util-visit';

/** The checkbox of `- [x]` has no label of its own, so a screen reader would read a control without a name. */
export function rehypeTaskLists() {
  return (tree: Root): void => {
    visit(tree, 'element', ({ tagName, properties }) => {
      if (tagName === 'input' && properties.type === 'checkbox') properties.ariaLabel = properties.checked ? 'Done' : 'To do';
    });
  };
}
