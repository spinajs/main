import type { Parents, RootContent, Table, TableRow } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { visit } from 'unist-util-visit';
import { visitParents } from 'unist-util-visit-parents';
import { GENERAL_PACKAGE, parseMarkdown, resolveDocLink, routeOf } from './content-rules.ts';
import type { ConventionProblem } from './markdown-conventions.ts';

export const PACKAGE_KINDS = ['Core', 'Driver', 'Integration', 'Tooling', 'Contracts', 'Example'] as const;

export type PackageKind = (typeof PACKAGE_KINDS)[number];

export type IndexMember =
  | { kind: 'package'; name: string; description: string | undefined; packageKind: PackageKind | undefined }
  | { kind: 'page'; sourcePath: string };

export interface IndexGroup {
  label: string;
  /** The paragraph above the first link of the section. */
  description?: string;
  members: IndexMember[];
}

/** The docs index, relative to `docs/`. */
export const INDEX_SOURCE = 'README.md';

/** Sections that list pages. A page inside a package folder would otherwise pull its package out of its area. */
const PAGE_LISTS: readonly string[] = ['Guides', "What's new"];

export function parseIndexGroups(readme: string): IndexGroup[] {
  const groups: IndexGroup[] = [];
  const claimed = new Set<string>();
  let current: IndexGroup | undefined;
  for (const node of parseMarkdown(readme).children) {
    if (node.type === 'heading' && node.depth === 2) {
      const label = toString(node).trim();
      current = PAGE_LISTS.includes(label) ? undefined : { label, members: [] };
      if (current !== undefined) groups.push(current);
    } else if (current !== undefined) {
      collectMembers(node, current, claimed);
      if (node.type === 'paragraph' && current.members.length === 0) current.description ??= toString(node).trim();
    }
  }
  return groups.filter((group) => group.members.length > 0);
}

/** The docs pages linked under one H2 of the index, in reading order. */
export function sectionPages(readme: string, heading: string): string[] {
  const pages = new Set<string>();
  let inSection = false;
  for (const node of parseMarkdown(readme).children) {
    if (node.type === 'heading' && node.depth <= 2) inSection = node.depth === 2 && toString(node).trim() === heading;
    if (!inSection) continue;
    visit(node, 'link', (link) => {
      const target = resolveDocLink(INDEX_SOURCE, link.url);
      if (target.kind === 'doc') pages.add(target.sourcePath);
    });
  }
  return [...pages];
}

/** Every row of a package table (first header `Package`) names one of PACKAGE_KINDS in its `Kind` column. */
export function validateIndex(readme: string): ConventionProblem[] {
  const problems: ConventionProblem[] = [];
  visit(parseMarkdown(readme), 'table', (table) => {
    if (!isPackageTable(table)) return;
    const kindColumn = columnIndex(table, 'Kind');
    for (const row of table.children.slice(1)) {
      const line = row.position?.start.line ?? 0;
      const written = kindColumn === undefined ? '' : cellText(row, kindColumn);
      if (written === '') problems.push({ line, rule: 'kind', message: 'package row has no Kind' });
      else if (!isPackageKind(written)) {
        problems.push({ line, rule: 'kind', message: `unknown kind "${written}"; use Core, Driver, Integration, Tooling, Contracts or Example` });
      }
    }
  });
  return problems;
}

export function packageKinds(readme: string): Map<string, PackageKind> {
  const kinds = new Map<string, PackageKind>();
  for (const member of parseIndexGroups(readme).flatMap((group) => group.members)) {
    if (member.kind === 'package' && member.packageKind !== undefined) kinds.set(member.name, member.packageKind);
  }
  return kinds;
}

export function isPackageKind(value: string): value is PackageKind {
  return (PACKAGE_KINDS as readonly string[]).includes(value);
}

function collectMembers(node: RootContent, group: IndexGroup, claimed: Set<string>): void {
  visitParents(node, 'link', (link, ancestors) => {
    const target = resolveDocLink(INDEX_SOURCE, link.url);
    if (target.kind !== 'doc') return;
    const packageName = routeOf(target.sourcePath).package;
    const key = packageName === GENERAL_PACKAGE ? `page:${target.sourcePath}` : `package:${packageName}`;
    if (claimed.has(key)) return;
    claimed.add(key);
    group.members.push(
      packageName === GENERAL_PACKAGE
        ? { kind: 'page', sourcePath: target.sourcePath }
        : { kind: 'package', name: packageName, description: rowDescription(ancestors), packageKind: rowKind(ancestors) },
    );
  });
}

/** The table row whose first cell holds the link; a link in another cell does not describe its target. */
function packageRow(ancestors: readonly Parents[]): TableRow | undefined {
  const row = ancestors.findLast((ancestor): ancestor is TableRow => ancestor.type === 'tableRow');
  const first = row?.children[0];
  return first !== undefined && ancestors.includes(first) ? row : undefined;
}

function rowDescription(ancestors: readonly Parents[]): string | undefined {
  const second = packageRow(ancestors)?.children[1];
  if (second === undefined) return undefined;
  const text = toString(second).trim();
  return text === '' ? undefined : text;
}

function rowKind(ancestors: readonly Parents[]): PackageKind | undefined {
  const table = ancestors.findLast((ancestor): ancestor is Table => ancestor.type === 'table');
  const row = packageRow(ancestors);
  if (table === undefined || row === undefined || !isPackageTable(table)) return undefined;
  const kindColumn = columnIndex(table, 'Kind');
  const written = kindColumn === undefined ? '' : cellText(row, kindColumn);
  return isPackageKind(written) ? written : undefined;
}

function isPackageTable(table: Table): boolean {
  return columnIndex(table, 'Package') === 0;
}

function columnIndex(table: Table, header: string): number | undefined {
  const index = table.children[0]?.children.findIndex((cell) => toString(cell).trim() === header) ?? -1;
  return index === -1 ? undefined : index;
}

export function cellText(row: TableRow, column: number): string {
  const cell = row.children[column];
  return cell === undefined ? '' : toString(cell).trim();
}
