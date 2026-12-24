import type { Element, Root } from 'hast';
import { expect, it } from 'vitest';
import { rehypeTables } from '../src/markdown/rehype-tables.ts';

it('puts each table into a box that scrolls and a box that does not', () => {
  const table: Element = { type: 'element', tagName: 'table', properties: {}, children: [] };
  const aside: Element = { type: 'element', tagName: 'aside', properties: {}, children: [structuredClone(table)] };
  const tree: Root = { type: 'root', children: [table, aside] };
  rehypeTables()(tree);
  const boxed = { properties: { className: ['dp-table'] }, children: [{ properties: { className: ['dp-table-scroll'] }, children: [{ tagName: 'table' }] }] };
  expect(tree.children).toMatchObject([boxed, { tagName: 'aside', children: [boxed] }]);
});
