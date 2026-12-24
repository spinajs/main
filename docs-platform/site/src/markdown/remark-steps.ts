import type { BlockContent, DefinitionContent, Root, RootContent } from 'mdast';
import { toString } from 'mdast-util-to-string';

const BLOCK_TYPES: ReadonlySet<string> = new Set(['blockquote', 'code', 'html', 'list', 'paragraph', 'table', 'thematicBreak', 'definition', 'footnoteDefinition']);

/**
 * A section under a heading whose text is exactly `Steps` and that starts with a numbered list becomes one
 * numbered list: code and paragraphs between the items join the step above, and a list that continues the
 * numbering after them joins the first. Blocks after the last numbered list (in recipes, usually the complete
 * sample) stay below the steps. Any other Steps section stays as written.
 */
export function remarkSteps() {
  return (tree: Root): void => {
    for (let index = 0; index < tree.children.length; index += 1) {
      const heading = tree.children[index];
      const list = tree.children[index + 1];
      if (heading?.type !== 'heading' || toString(heading) !== 'Steps' || list?.type !== 'list' || list.ordered !== true) continue;
      const last = lastOrderedList(tree, index + 1, sectionEnd(tree, index + 2));
      const kept: RootContent[] = [];
      for (const node of tree.children.slice(index + 2, last + 1)) {
        if (node.type === 'list' && node.ordered === true) list.children.push(...node.children);
        else if (isBlock(node) && list.children.length > 0) list.children.at(-1)?.children.push(node);
        else kept.push(node);
      }
      tree.children.splice(index + 2, last - index - 1, ...kept);
      // The joined blocks need the step's own text in a paragraph, also when its list was written without blank lines.
      list.spread = true;
      list.data = { ...list.data, hProperties: { className: ['dp-steps'] } };
    }
  };
}

function sectionEnd(tree: Root, from: number): number {
  const next = tree.children.findIndex((node, index) => index >= from && node.type === 'heading');
  return next === -1 ? tree.children.length : next;
}

function lastOrderedList(tree: Root, first: number, end: number): number {
  let last = first;
  for (let index = first; index < end; index += 1) {
    const node = tree.children[index];
    if (node?.type === 'list' && node.ordered === true) last = index;
  }
  return last;
}

function isBlock(node: RootContent): node is BlockContent | DefinitionContent {
  return BLOCK_TYPES.has(node.type);
}
