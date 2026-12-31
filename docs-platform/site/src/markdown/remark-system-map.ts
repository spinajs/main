import type { List, ListItem, PhrasingContent, Root, RootContent } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { box, paragraph, span } from './elements.ts';

const MAP = 'How SpinaJS fits together';
const SEPARATOR = ' · ';

/**
 * Below `## How SpinaJS fits together` each H3 with a list is a part of a drawing. Items with text after a bold name are the boxes of
 * a stage, and the stages stand side by side. A list of names alone is a row of steps. The style guide has the syntax.
 */
export function remarkSystemMap() {
  return ({ children }: Root): void => {
    const start = children.findIndex((node) => isHeading(node, 2) && toString(node) === MAP) + 1;
    if (start === 0) return;
    const next = children.findIndex((node, index) => index >= start && isHeading(node, 2));
    const section = children.slice(start, next === -1 ? undefined : next);
    const map = box(['dp-map', 'not-content'], []);
    const result: RootContent[] = [];
    for (let index = 0; index < section.length; index += 1) {
      const [heading, list] = [section[index], section[index + 1]];
      if (heading === undefined) break;
      if (!isHeading(heading, 3) || list?.type !== 'list') {
        result.push(heading);
        continue;
      }
      index += 1;
      if (list.children.every((item) => nameOf(item).rest.length === 0)) {
        result.push(box(['dp-map__flow', 'not-content'], [heading, listOf(list, list.children.map(step))]));
      } else {
        if (map.children.length === 0) result.push(map);
        map.children.push(box(['dp-map__stage'], [heading, listOf(list, list.children.map((item) => part(item, list.ordered === true)))]));
      }
    }
    children.splice(start, section.length, ...result);
  };
}

function isHeading(node: RootContent, depth: number): node is Extract<RootContent, { type: 'heading' }> {
  return node.type === 'heading' && node.depth === depth;
}

/** `***Name***` is the main box of the drawing. */
function nameOf({ children: [first] }: ListItem): { name: PhrasingContent[]; main: boolean; rest: PhrasingContent[] } {
  const [name, ...rest] = first?.type === 'paragraph' ? first.children : [];
  if (name?.type === 'strong') return { name: name.children, main: false, rest };
  if (name?.type === 'emphasis') return { name: name.children.flatMap((node) => (node.type === 'strong' ? node.children : [node])), main: true, rest };
  return { name: name ? [name] : [], main: false, rest };
}

function step(item: ListItem): ListItem {
  const { name, main } = nameOf(item);
  return { ...item, spread: false, data: { hProperties: main ? { className: ['dp-map__main'] } : {} }, children: [{ type: 'paragraph', children: name }] };
}

/** An ordered item keeps its text, and the list below it names what comes out of it. A bullet is a group of names. */
function part(item: ListItem, ordered: boolean): ListItem {
  const { name, main, rest } = nameOf(item);
  const [first] = rest;
  const text: PhrasingContent[] = first?.type === 'text' ? [{ ...first, value: first.value.replace(/^:\s*/, '') }, ...rest.slice(1)] : rest;
  const output = item.children.find((node) => node.type === 'list');
  return {
    type: 'listItem',
    spread: true,
    data: { hProperties: main ? { className: ['dp-map__main'] } : {} },
    children: [
      box(['dp-map__card'], [paragraph('dp-map__name', name), ordered ? paragraph('dp-map__text', text) : chips(toString(text))]),
      ...(output ? [chips(toString(output))] : []),
    ],
  };
}

function chips(names: string): List {
  const items = names.split(SEPARATOR).map((name): ListItem => ({ type: 'listItem', children: [{ type: 'paragraph', children: [span(['dp-chip'], [{ type: 'text', value: name }])] }] }));
  return { type: 'list', data: { hProperties: { className: ['dp-chips'], role: 'list' } }, children: items };
}

function listOf(list: List, children: ListItem[]): List {
  return { ...list, spread: false, data: { hProperties: { role: 'list' } }, children };
}
