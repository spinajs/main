import type { Element, ElementContent, Properties, Root, RootContent } from 'hast';
import { toString } from 'mdast-util-to-string';

interface Options {
  /** The path of each page in docs/, by its address on the site. */
  sources: ReadonlyMap<string, string>;
}

interface Check {
  box: Element;
  title: Element;
  text: ElementContent[];
  link: Element;
}

/** A task list whose items all read `**Title.** text [Why](page)` becomes rows to tick, with the progress above the first one. */
export function rehypeChecklists({ sources }: Options) {
  return (tree: Root): void => {
    const groups: { heading: Element; label: string; count: number }[] = [];
    let heading: Element | undefined;
    for (const node of [...tree.children]) {
      if (node.type !== 'element') continue;
      if (/^h[2-6]$/.test(node.tagName)) heading = node;
      const checks = node.tagName === 'ul' ? readChecks(node) : undefined;
      if (heading === undefined || checks === undefined) continue;
      groups.push({ heading, label: toString(heading), count: checks.length });
      node.properties.className = ['dp-checklist', 'not-content'];
      node.properties.role = 'list';
      node.children = checks.map((check) => row(check, sources));
      insertBefore(tree, node, element('p', { className: ['dp-checklist-count'], dataPagefindIgnore: '' }, [text(countOf(checks.length))]));
    }
    if (groups[0]) insertBefore(tree, groups[0].heading, progress(groups));
  };
}

function readChecks(list: Element): Check[] | undefined {
  const items = list.children.filter((node) => node.type === 'element').map(readCheck);
  const checks = items.filter((check) => check !== undefined);
  return checks.length > 0 && checks.length === items.length ? checks : undefined;
}

function readCheck({ children }: Element): Check | undefined {
  const [box, title, ...rest] = children.filter((node) => node.type !== 'text' || node.value.trim() !== '');
  const link = rest.pop();
  if (!isElement(box, 'input') || !isElement(title, 'strong') || !isElement(link, 'a')) return undefined;
  return { box, title, text: children.slice(children.indexOf(title) + 1, children.indexOf(link)), link };
}

function row({ box, title, text: description, link }: Check, sources: Options['sources']): Element {
  const last = title.children.at(-1);
  if (last?.type === 'text') last.value = last.value.replace(/\.$/, '');
  link.properties.className = ['dp-card__action'];
  const source = sources.get(String(link.properties.href).replace(/#.*/, ''));
  return element('li', {}, [
    // The label is the name of the box; the one for plain task lists would hide it.
    element('label', {}, [{ ...box, properties: { ...box.properties, ariaLabel: undefined } }, title]),
    element('p', { className: ['dp-card__text'] }, description),
    ...(source === undefined ? [] : [element('p', { className: ['dp-card__note'], dataPagefindIgnore: '' }, [element('span', {}, [text('Source')]), text(` ${source}`)])]),
    link,
  ]);
}

/** scripts/checklist.ts turns the number of checks into the number done. */
function progress(groups: readonly { label: string; count: number }[]): Element {
  const total = groups.reduce((sum, { count }) => sum + count, 0);
  const chips = groups.map(({ label, count }) => element('li', {}, [element('span', { className: ['dp-chip'] }, [text(`${label} ${String(count)}`)])]));
  return element('div', { className: ['dp-checklist-progress', 'not-content'], dataPagefindIgnore: '' }, [
    element('p', { role: 'status' }, [text(countOf(total))]),
    element('button', { type: 'button', hidden: true }, [text('Reset')]),
    element('ul', { className: ['dp-chips'], role: 'list' }, chips),
    element('div', { ariaHidden: 'true' }, []),
  ]);
}

function countOf(count: number): string {
  return count === 1 ? '1 check' : `${String(count)} checks`;
}

function isElement(node: ElementContent | undefined, tagName: string): node is Element {
  return node?.type === 'element' && node.tagName === tagName;
}

function element(tagName: string, properties: Properties, children: ElementContent[]): Element {
  return { type: 'element', tagName, properties, children };
}

function text(value: string): ElementContent {
  return { type: 'text', value };
}

function insertBefore({ children }: Root, node: RootContent, added: Element): void {
  children.splice(children.indexOf(node), 0, added);
}
