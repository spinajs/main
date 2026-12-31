import { featureCardTables } from '@docs-platform/model/package-readme';
import type { Blockquote, Code, Emphasis, List, ListItem, Paragraph, PhrasingContent, Root, Table, TableRow } from 'mdast';
import { toString } from 'mdast-util-to-string';

/** What a column of the table is on the card. `where` holds links: a single one makes the whole card a link. */
type Part = 'title' | 'text' | 'label' | 'chip' | 'command' | 'note' | 'where';

interface Layout {
  parts: readonly Part[];
  large?: boolean;
  /** The last line of a card that is a link. A card with a chip has it only when it names no package there. */
  action?: string;
}

const FEATURES: Layout = { parts: ['title', 'text'] };
const LAYOUTS: ReadonlyMap<string, Layout> = new Map<string, Layout>([
  ['Tool | What you get | Command | Packages', { parts: ['title', 'text', 'command', 'note'], large: true }],
  ['Example | What it shows | Part | Packages', { parts: ['title', 'text', 'label', 'note'], large: true, action: 'Open example' }],
  ['Tool | How | What it does | Where', { parts: ['title', 'chip', 'text', 'where'], action: 'Read the guide' }],
]);
const SAMPLES = 'The code at a glance';

/**
 * The feature tables of a package README, and the tables with the columns above, become the cards of components/ui/Card.astro.
 * A sample under `## The code at a glance` moves into the card with the same link as its H3.
 */
export function remarkFeatureCards() {
  return (tree: Root): void => {
    const features = new Set(featureCardTables(tree));
    for (const table of tree.children.filter((node) => node.type === 'table')) {
      const layout = features.has(table) ? FEATURES : LAYOUTS.get(table.children[0]?.children.map((cell) => toString(cell)).join(' | ') ?? '');
      if (layout) tree.children[tree.children.indexOf(table)] = cardList(table, layout, tree);
    }
  };
}

function cardList(table: Table, layout: Layout, tree: Root): List {
  const children = table.children.slice(1).map((row) => card(row, layout, tree));
  dropEmptySamples(tree);
  return { type: 'list', data: { hProperties: { className: ['dp-cards', ...(layout.large ? ['dp-cards--large'] : []), 'not-content'], role: 'list' } }, children };
}

function card(row: TableRow, { parts, action }: Layout, tree: Root): ListItem {
  const cell = (part: Part): PhrasingContent[] => row.children[parts.indexOf(part)]?.children ?? [];
  const [label, chip, where] = [cell('label'), cell('chip'), cell('where')];
  const [link, ...others] = where.filter((node) => node.type === 'link');
  const single = others.length === 0 ? link : undefined;
  const title: PhrasingContent[] = single ? [{ ...single, children: cell('title') }] : cell('title');
  const url = title[0]?.type === 'link' ? title[0].url : undefined;
  const sample = url === undefined ? undefined : takeSample(tree, url);
  // The name of a page says the same as the title of its card; the name of a package does not.
  const note = single ? single.children.filter((node) => node.type === 'inlineCode') : [...cell('note'), ...where];

  const badge = chip.length > 0 ? [span(['dp-chip', ...(toString(chip) === 'Package' ? ['dp-chip--accent'] : [])], chip)] : [];
  const hasAction = action !== undefined && url !== undefined && (chip.length === 0 || note.length === 0);
  const foot = [
    ...(note.length > 0 ? [span(['dp-card__note'], note)] : []),
    ...(!hasAction ? [] : [span(['dp-card__action'], [{ type: 'text', value: action }], { ariaHidden: 'true' })]),
  ];
  return {
    type: 'listItem',
    // Without it the paragraphs lose their <p>.
    spread: true,
    data: { hProperties: { className: ['dp-card'], ...(label.length > 0 ? { dataFilter: toString(label) } : {}) } },
    children: [
      ...(label.length > 0 ? [paragraph('dp-card__head', [span(['dp-card__label'], label)], 'div')] : []),
      // The title is no heading: it would take the id of a real heading below it, and links from GitHub would break.
      paragraph('dp-card__title', [...title, ...badge]),
      paragraph('dp-card__text', cell('text')),
      ...(sample ? [codeBox(sample)] : []),
      ...(cell('command').length > 0 ? [paragraph('dp-card__command', cell('command'))] : []),
      ...(foot.length > 0 ? [paragraph('dp-card__foot', foot, 'div')] : []),
    ],
  };
}

function takeSample({ children }: Root, url: string): Code | undefined {
  const at = children.findIndex((node) => node.type === 'heading' && node.depth === 3 && node.children[0]?.type === 'link' && node.children[0].url === url);
  const code = children[at + 1];
  if (at === -1 || code?.type !== 'code') return undefined;
  children.splice(at, 2);
  return code;
}

/** Once all samples are in the cards, their section has no heading of its own. A sample without a card stays below it. */
function dropEmptySamples({ children }: Root): void {
  const at = children.findIndex((node) => node.type === 'heading' && node.depth === 2 && toString(node) === SAMPLES);
  const next = children.slice(at + 1).find((node) => node.type === 'heading');
  if (at !== -1 && next?.depth !== 3) children.splice(at, 1);
}

function paragraph(className: string, children: PhrasingContent[], hName = 'p'): Paragraph {
  return { type: 'paragraph', data: { hName, hProperties: { className: [className] } }, children };
}

function span(className: string[], children: PhrasingContent[], properties: { ariaHidden?: 'true' } = {}): Emphasis {
  return { type: 'emphasis', data: { hName: 'span', hProperties: { className, ...properties } }, children };
}

function codeBox(code: Code): Blockquote {
  return { type: 'blockquote', data: { hName: 'div', hProperties: { className: ['dp-card__code'] } }, children: [code] };
}
