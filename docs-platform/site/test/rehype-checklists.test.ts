import type { Element, ElementContent, Root } from 'hast';
import { toString } from 'mdast-util-to-string';
import { expect, it } from 'vitest';
import { rehypeChecklists } from '../src/markdown/rehype-checklists.ts';

const el = (tagName: string, children: ElementContent[] = [], properties: Element['properties'] = {}): Element => ({ type: 'element', tagName, properties, children });
const text = (value: string): ElementContent => ({ type: 'text', value });
const box = (): Element => el('input', [], { type: 'checkbox', disabled: true, ariaLabel: 'To do' });
const check = (title: string, href: string): Element => el('li', [box(), text(' '), el('strong', [text(title)]), text(' Do it. '), el('a', [text('Why')], { href })]);

const run = (...children: Element[]): Element[] => {
  const tree: Root = { type: 'root', children };
  rehypeChecklists({ sources: new Map([['/http/', 'http/README.md']]) })(tree);
  return tree.children.filter((node) => node.type === 'element');
};

it('makes rows of the items, with the path of the page, and counts them per group', () => {
  const [progress, , count, list, , single] = run(
    el('h2', [text('Build')]),
    el('ul', [check('One.', '/http/#routes'), check('Two.', 'https://example.org/')]),
    el('h2', [text('Data')]),
    el('ul', [check('Three.', '/http/')]),
  );
  expect(progress?.children.map((node) => toString(node))).toEqual(['3 checks', 'Reset', 'Build 2Data 1', '']);
  expect([count, single].map((node) => toString(node))).toEqual(['2 checks', '1 check']);
  expect(list?.children.map((item) => 'children' in item && item.children.map((node) => toString(node).trim()))).toEqual([
    ['One', 'Do it.', 'Source http/README.md', 'Why'],
    ['Two', 'Do it.', 'Why'],
  ]);
  expect(list?.children[0]).toMatchObject({ children: [{ tagName: 'label', children: [{ properties: { disabled: true, ariaLabel: undefined } }, {}] }, {}, {}, {}] });
});

it('leaves a list alone when one item has another shape', () => {
  const list = el('ul', [check('One.', '/http/'), el('li', [box(), text(' Plain.')])]);
  expect(run(el('h2', [text('Build')]), list)).toEqual([el('h2', [text('Build')]), list]);
  expect(list.children).toHaveLength(2);
});
