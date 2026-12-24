import type { Element, Root } from 'hast';
import { expect, it } from 'vitest';
import { rehypeTaskLists } from '../src/markdown/rehype-task-lists.ts';

it('names each checkbox after its state', () => {
  const checkbox = (checked: boolean): Element => ({ type: 'element', tagName: 'input', properties: { type: 'checkbox', checked, disabled: true }, children: [] });
  const tree: Root = { type: 'root', children: [checkbox(false), checkbox(true)] };
  rehypeTaskLists()(tree);
  expect(tree.children).toMatchObject([{ properties: { ariaLabel: 'To do' } }, { properties: { ariaLabel: 'Done' } }]);
});
