import type { Root } from 'hast';

/**
 * Starlight renders entry.data.title as the page h1. Runs after rehypeHeadingIds so the dropped h1 still
 * counted for github-slugger: a later "## Configuration" under "# Configuration" keeps GitHub's "configuration-1".
 */
export function rehypeDropTitle() {
  return (tree: Root): void => {
    const index = tree.children.findIndex((node) => node.type === 'element');
    const first = tree.children[index];
    if (first?.type === 'element' && first.tagName === 'h1') tree.children.splice(index, 1);
  };
}
