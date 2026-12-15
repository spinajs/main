import { GENERAL_PACKAGE, type DocFileInfo } from '@docs-platform/model/content-rules';
import type { IndexGroup } from '@docs-platform/model/index-groups';

export type SidebarItem = { label: string; link: string } | { label: string; collapsed?: boolean; items: SidebarItem[] };

export const OTHER_GROUP = 'Other';
export const OVERVIEW_LABEL = 'Overview';

const NUMBER_PREFIX = /^(\d+)-/;

export function buildSidebar(pages: readonly DocFileInfo[], groups: readonly IndexGroup[], packageFolders: ReadonlySet<string>): SidebarItem[] {
  const byPackage = groupBy(pages, (page) => page.package);
  const bySource = new Map(pages.map((page) => [page.sourcePath, page]));
  const placed = new Set<string>();
  const items: SidebarItem[] = [];
  const home = pages.find((page) => page.id === 'index');
  if (home !== undefined) {
    placed.add(`page:${home.sourcePath}`);
    items.push({ label: home.title, link: home.url });
  }
  for (const group of groups) {
    const groupItems: SidebarItem[] = [];
    for (const member of group.members) {
      const key = member.kind === 'page' ? `page:${member.sourcePath}` : `package:${member.name}`;
      const page = member.kind === 'page' ? bySource.get(member.sourcePath) : undefined;
      const packagePages = member.kind === 'package' ? byPackage.get(member.name) : undefined;
      if (placed.has(key) || (page === undefined && packagePages === undefined)) continue;
      placed.add(key);
      if (page !== undefined) groupItems.push({ label: page.title, link: page.url });
      if (member.kind === 'package' && packagePages !== undefined) groupItems.push(folderGroup(member.name, packagePages, packageFolders));
    }
    if (groupItems.length > 0) items.push({ label: group.label, items: groupItems });
  }
  const other: SidebarItem[] = [];
  for (const page of byPackage.get(GENERAL_PACKAGE) ?? []) {
    if (!placed.has(`page:${page.sourcePath}`)) other.push({ label: page.title, link: page.url });
  }
  for (const [name, packagePages] of [...byPackage].sort(([a], [b]) => a.localeCompare(b))) {
    if (name !== GENERAL_PACKAGE && !placed.has(`package:${name}`)) other.push(folderGroup(name, packagePages, packageFolders));
  }
  if (other.length > 0) items.push({ label: OTHER_GROUP, items: other });
  return items;
}

export function byFileOrder(a: DocFileInfo, b: DocFileInfo): number {
  const nameA = fileName(a);
  const nameB = fileName(b);
  const numberA = NUMBER_PREFIX.exec(nameA)?.[1];
  const numberB = NUMBER_PREFIX.exec(nameB)?.[1];
  if (numberA !== undefined && numberB !== undefined && Number(numberA) !== Number(numberB)) return Number(numberA) - Number(numberB);
  if ((numberA === undefined) !== (numberB === undefined)) return numberA === undefined ? 1 : -1;
  return nameA.localeCompare(nameB);
}

function folderGroup(name: string, pages: readonly DocFileInfo[], packageFolders: ReadonlySet<string>): SidebarItem {
  const overview = packageFolders.has(name) ? undefined : pages.find((page) => page.id === name);
  return { label: overview?.title ?? name, collapsed: true, items: folderItems(name, pages) };
}

function folderItems(folder: string, pages: readonly DocFileInfo[]): SidebarItem[] {
  const index = pages.find((page) => page.id === folder);
  const direct: DocFileInfo[] = [];
  const subfolders = new Map<string, DocFileInfo[]>();
  for (const page of pages) {
    if (page === index) continue;
    const rest = page.sourcePath.slice(folder.length + 1);
    const slash = rest.indexOf('/');
    if (slash === -1) {
      direct.push(page);
      continue;
    }
    const child = `${folder}/${rest.slice(0, slash)}`;
    subfolders.set(child, [...(subfolders.get(child) ?? []), page]);
  }
  return [
    ...(index === undefined ? [] : [{ label: OVERVIEW_LABEL, link: index.url }]),
    ...direct.sort(byFileOrder).map((page) => ({ label: page.title, link: page.url })),
    ...[...subfolders]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([child, childPages]) => ({ label: child.slice(folder.length + 1), collapsed: true, items: folderItems(child, childPages) })),
  ];
}

function fileName(page: DocFileInfo): string {
  return page.sourcePath.slice(page.sourcePath.lastIndexOf('/') + 1);
}

function groupBy<T>(values: readonly T[], keyOf: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) groups.set(keyOf(value), [...(groups.get(keyOf(value)) ?? []), value]);
  return groups;
}
