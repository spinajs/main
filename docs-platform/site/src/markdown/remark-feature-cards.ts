import { featureCardTables } from '@docs-platform/model/package-readme';
import type { List, Paragraph, Root, Table, TableCell } from 'mdast';

/** The feature tables of a package README become the cards of components/ui/Card.astro. */
export function remarkFeatureCards() {
  return (tree: Root): void => {
    for (const table of featureCardTables(tree)) tree.children[tree.children.indexOf(table)] = cardList(table);
  };
}

function cardList(table: Table): List {
  return {
    type: 'list',
    data: { hProperties: { className: ['dp-cards', 'not-content'], role: 'list' } },
    children: table.children.slice(1).map((row) => ({
      type: 'listItem',
      // Without it the paragraphs lose their <p>.
      spread: true,
      data: { hProperties: { className: ['dp-card'] } },
      // The title is no heading: it would take the id of a real heading below it, and links from GitHub would break.
      children: [paragraph('dp-card__title', row.children[0]), paragraph('dp-card__text', row.children[1])],
    })),
  };
}

function paragraph(className: string, cell: TableCell | undefined): Paragraph {
  return { type: 'paragraph', data: { hProperties: { className: [className] } }, children: cell?.children ?? [] };
}
