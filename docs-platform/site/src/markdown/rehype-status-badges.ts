import { statusLabel, type DocStatus } from '@docs-platform/model/markdown-conventions';
import type { Root } from 'hast';
import { visit } from 'unist-util-visit';

const HEADING = /^h[1-6]$/;
const STATUSES: ReadonlySet<unknown> = new Set<DocStatus>(['experimental', 'deprecated', 'new']);

/** Runs after rehypeHeadingIds, so the badge text stays out of the heading id and the table of contents. */
export function rehypeStatusBadges() {
  return (tree: Root): void => {
    visit(tree, 'element', (node) => {
      const { dataStatus, dataSince } = node.properties;
      if (!HEADING.test(node.tagName) || !isStatus(dataStatus)) return;
      const label = statusLabel(typeof dataSince === 'string' ? { status: dataStatus, since: dataSince } : { status: dataStatus });
      node.children.push({ type: 'element', tagName: 'span', properties: { className: ['dp-badge', `dp-badge--${dataStatus}`], dataPagefindIgnore: '' }, children: [{ type: 'text', value: label }] });
    });
  };
}

function isStatus(value: unknown): value is DocStatus {
  return STATUSES.has(value);
}
