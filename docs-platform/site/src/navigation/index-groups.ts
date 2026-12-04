import { GENERAL_PACKAGE, parseMarkdown, resolveDocLink, routeOf } from '@docs-platform/model/content-rules';
import type { Parents, RootContent, TableRow } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { visitParents } from 'unist-util-visit-parents';

export type IndexMember = { kind: 'package'; name: string; description: string | undefined } | { kind: 'page'; sourcePath: string };

export interface IndexGroup {
  label: string;
  members: IndexMember[];
}

const INDEX_SOURCE = 'README.md';

export function parseIndexGroups(readme: string): IndexGroup[] {
  const groups: IndexGroup[] = [];
  const claimed = new Set<string>();
  let current: IndexGroup | undefined;
  for (const node of parseMarkdown(readme).children) {
    if (node.type === 'heading' && node.depth === 2) {
      current = { label: toString(node).trim(), members: [] };
      groups.push(current);
    } else if (current !== undefined) {
      collectMembers(node, current, claimed);
    }
  }
  return groups.filter((group) => group.members.length > 0);
}

function collectMembers(node: RootContent, group: IndexGroup, claimed: Set<string>): void {
  visitParents(node, 'link', (link, ancestors) => {
    const target = resolveDocLink(INDEX_SOURCE, link.url);
    if (target.kind !== 'doc') return;
    const packageName = routeOf(target.sourcePath).package;
    const key = packageName === GENERAL_PACKAGE ? `page:${target.sourcePath}` : `package:${packageName}`;
    if (claimed.has(key)) return;
    claimed.add(key);
    group.members.push(packageName === GENERAL_PACKAGE ? { kind: 'page', sourcePath: target.sourcePath } : { kind: 'package', name: packageName, description: rowDescription(ancestors) });
  });
}

function rowDescription(ancestors: readonly Parents[]): string | undefined {
  const row = ancestors.findLast((ancestor): ancestor is TableRow => ancestor.type === 'tableRow');
  const [first, second] = row?.children ?? [];
  if (first === undefined || second === undefined || !ancestors.includes(first)) return undefined;
  const text = toString(second).trim();
  return text === '' ? undefined : text;
}
