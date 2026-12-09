import { codeTabGroups, codeTitle, withoutTitle } from '@docs-platform/model/markdown-conventions';
import type { Blockquote, Code, Paragraph, Parent, Root } from 'mdast';
import { visit } from 'unist-util-visit';

/**
 * Adjacent titled code blocks become one tab set labelled by their titles. Every panel stays visible in the
 * server markup, so the page reads in full without JavaScript; scripts/code-tabs.ts hides the inactive ones.
 */
export function remarkCodeTabs() {
  return (tree: Root): void => {
    let sets = 0;
    visit(tree, (node) => {
      if (!('children' in node)) return;
      const parent: Parent = node;
      for (const group of codeTabGroups(parent)) {
        const [first] = group;
        if (first === undefined) continue;
        parent.children.splice(parent.children.indexOf(first), group.length, tabSet(group, `dp-tabs-${String(sets)}`));
        sets += 1;
      }
    });
  };
}

function tabSet(group: readonly Code[], id: string): Blockquote {
  const tablist: Paragraph = {
    type: 'paragraph',
    data: { hName: 'div', hProperties: { role: 'tablist' } },
    children: group.map((code, index) => ({
      type: 'emphasis',
      data: { hName: 'button', hProperties: { type: 'button', role: 'tab', id: `${id}-tab-${String(index)}`, ariaControls: `${id}-panel-${String(index)}` } },
      children: [{ type: 'text', value: codeTitle(code.meta) ?? '' }],
    })),
  };
  const panels = group.map(
    (code, index): Blockquote => ({
      type: 'blockquote',
      data: { hName: 'div', hProperties: { role: 'tabpanel', id: `${id}-panel-${String(index)}`, ariaLabelledby: `${id}-tab-${String(index)}` } },
      // The tab already names the file; a title left in the meta would make Expressive Code draw it a second time.
      children: [{ ...code, meta: withoutTitle(code.meta) }],
    }),
  );
  return { type: 'blockquote', data: { hName: 'div', hProperties: { className: ['dp-code-tabs'] } }, children: [tablist, ...panels] };
}
